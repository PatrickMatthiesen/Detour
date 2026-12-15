using System.Buffers;
using System.Buffers.Binary;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using SkiaSharp;

namespace Detour.Api;

public sealed record DownloadedPhoto(Stream Content, string ContentType, long Length) : IDisposable
{
    public void Dispose() => Content.Dispose();
}

public sealed class PhotoDownloader(IHttpClientFactory clients)
{
    public const long MaxDownloadBytes = 10 * 1024 * 1024;
    private const long MaxDecodedPixels = 40_000_000;
    private const int MaxDimension = 1600;
    private const int JpegQuality = 85;
    private static readonly TimeSpan NormalizationTimeout = TimeSpan.FromSeconds(30);
    private static readonly string[] ImageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];

    public static SocketsHttpHandler CreateHandler() => new()
    {
        AllowAutoRedirect = false,
        UseProxy = false,
        MaxResponseHeadersLength = 32,
        ConnectCallback = async (context, cancellationToken) =>
        {
            var addresses = await Dns.GetHostAddressesAsync(context.DnsEndPoint.Host, cancellationToken);
            var address = addresses.FirstOrDefault(IsPublic) ?? throw new PhotoImportException("invalid_photo_url", "The image source resolved to a private or local address.");
            var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
            try
            {
                await socket.ConnectAsync(address, context.DnsEndPoint.Port, cancellationToken);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch { socket.Dispose(); throw; }
        }
    };

    public async Task<DownloadedPhoto> DownloadAsync(string value, CancellationToken cancellationToken)
    {
        var uri = ValidateUri(value);
        using var client = clients.CreateClient("photo-import");
        for (var redirects = 0; ; redirects++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, uri);
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if ((int)response.StatusCode is >= 300 and < 400 && response.Headers.Location is { } location)
            {
                if (redirects >= 4) throw new PhotoImportException("too_many_redirects", "The image source redirected too many times.");
                uri = ValidateUri(new Uri(uri, location).ToString());
                continue;
            }
            response.EnsureSuccessStatusCode();
            var contentType = response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
            if (contentType is null || !ImageTypes.Contains(contentType, StringComparer.Ordinal))
                throw new PhotoImportException("unsupported_content_type", "The image source did not return a supported image content type.");
            if (response.Content.Headers.ContentLength is > MaxDownloadBytes)
                throw new PhotoImportException("too_large", "The image source is larger than 10 MB.");

            await using var source = await response.Content.ReadAsStreamAsync(cancellationToken);
            return await NormalizeAsync(source, cancellationToken);
        }
    }

    public static Task<DownloadedPhoto> NormalizeAsync(Stream source, CancellationToken cancellationToken) =>
        NormalizeAsync(source, NormalizationTimeout, cancellationToken);

    public static async Task<DownloadedPhoto> NormalizeAsync(Stream source, TimeSpan timeout, CancellationToken cancellationToken)
    {
        if (timeout <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(timeout));
        var startedAt = Stopwatch.GetTimestamp();
        using var timeoutSource = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutSource.CancelAfter(timeout);
        var processingToken = timeoutSource.Token;
        try
        {
            ThrowIfCanceledOrTimedOut(cancellationToken, processingToken, startedAt, timeout);
            using var data = await ReadBoundedDataAsync(source, processingToken);
            ThrowIfCanceledOrTimedOut(cancellationToken, processingToken, startedAt, timeout);
            return NormalizeData(data, cancellationToken, processingToken, startedAt, timeout);
        }
        catch (OperationCanceledException ex) when (!cancellationToken.IsCancellationRequested && timeoutSource.IsCancellationRequested)
        {
            throw new TimeoutException("Image normalization timed out.", ex);
        }
    }

    private static DownloadedPhoto NormalizeData(
        SKData data,
        CancellationToken cancellationToken,
        CancellationToken processingToken,
        long startedAt,
        TimeSpan timeout)
    {
        ThrowIfCanceledOrTimedOut(cancellationToken, processingToken, startedAt, timeout);
        using var codec = SKCodec.Create(data);
        if (codec is null)
            throw InvalidImage();

        var info = codec.Info;
        if (info.Width <= 0 || info.Height <= 0)
            throw InvalidImage();
        if ((long)info.Width * info.Height > MaxDecodedPixels)
            throw new PhotoImportException("too_large", "The image dimensions are too large.");

        var origin = codec.EncodedOrigin;
        if (origin == SKEncodedOrigin.TopLeft && codec.EncodedFormat == SKEncodedImageFormat.Png)
            origin = TryReadPngExifOrigin(data.AsSpan());
        var (orientedWidth, orientedHeight) = SwapsDimensions(origin) ? (info.Height, info.Width) : (info.Width, info.Height);
        var (targetWidth, targetHeight) = ScaleToFit(orientedWidth, orientedHeight, MaxDimension);
        var needsResize = targetWidth != orientedWidth || targetHeight != orientedHeight;
        var needsTransform = origin != SKEncodedOrigin.TopLeft || needsResize;

        ThrowIfCanceledOrTimedOut(cancellationToken, processingToken, startedAt, timeout);
        using var srgb = SKColorSpace.CreateSrgb();
        var hasAlpha = info.AlphaType != SKAlphaType.Opaque;
        var decodeAlphaType = !hasAlpha
            ? SKAlphaType.Opaque
            : needsResize
                ? SKAlphaType.Premul
                : SKAlphaType.Unpremul;
        var decodeInfo = new SKImageInfo(info.Width, info.Height, SKColorType.Rgba8888, decodeAlphaType, srgb);
        using var decoded = new SKBitmap(decodeInfo);
        if (decoded.GetPixels() == IntPtr.Zero)
            throw InvalidImage();

        var decodeResult = codec.GetPixels(decodeInfo, decoded.GetPixels(), decoded.RowBytes, new SKCodecOptions(0));
        if (decodeResult != SKCodecResult.Success)
            throw InvalidImage();

        ThrowIfCanceledOrTimedOut(cancellationToken, processingToken, startedAt, timeout);
        SKBitmap? transformed = null;
        try
        {
            if (needsTransform)
            {
                if (hasAlpha && !needsResize)
                    DropAlphaInPlace(decoded, unpremultiply: false);
                var transformAlphaType = hasAlpha && needsResize ? SKAlphaType.Premul : SKAlphaType.Opaque;
                var sourceInfo = new SKImageInfo(info.Width, info.Height, SKColorType.Rgba8888, transformAlphaType, srgb);
                using var sourcePixmap = new SKPixmap(sourceInfo, decoded.GetPixels(), decoded.RowBytes);
                transformed = TransformBitmap(sourcePixmap, origin, orientedWidth, orientedHeight, targetWidth, targetHeight, transformAlphaType, srgb);
                if (hasAlpha && needsResize)
                    DropAlphaInPlace(transformed, unpremultiply: true);
            }
            else if (hasAlpha)
            {
                DropAlphaInPlace(decoded, unpremultiply: false);
            }

            ThrowIfCanceledOrTimedOut(cancellationToken, processingToken, startedAt, timeout);
            var finalBitmap = transformed ?? decoded;
            var opaqueInfo = new SKImageInfo(finalBitmap.Width, finalBitmap.Height, SKColorType.Rgba8888, SKAlphaType.Opaque, srgb);
            using var finalPixmap = new SKPixmap(opaqueInfo, finalBitmap.GetPixels(), finalBitmap.RowBytes);
            var output = new MemoryStream();
            try
            {
                if (!finalPixmap.Encode(output, SKEncodedImageFormat.Jpeg, JpegQuality) || output.Length == 0)
                    throw InvalidImage();
                ThrowIfCanceledOrTimedOut(cancellationToken, processingToken, startedAt, timeout);
                output.Position = 0;
                return new DownloadedPhoto(output, "image/jpeg", output.Length);
            }
            catch
            {
                output.Dispose();
                throw;
            }
        }
        finally
        {
            transformed?.Dispose();
        }
    }

    private static void ThrowIfCanceledOrTimedOut(
        CancellationToken cancellationToken,
        CancellationToken processingToken,
        long startedAt,
        TimeSpan timeout)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (processingToken.IsCancellationRequested || Stopwatch.GetElapsedTime(startedAt) >= timeout)
            throw new TimeoutException("Image normalization timed out.");
    }

    private static SKBitmap TransformBitmap(
        SKPixmap source,
        SKEncodedOrigin origin,
        int orientedWidth,
        int orientedHeight,
        int targetWidth,
        int targetHeight,
        SKAlphaType alphaType,
        SKColorSpace srgb)
    {
        var targetInfo = new SKImageInfo(targetWidth, targetHeight, SKColorType.Rgba8888, alphaType, srgb);
        var target = new SKBitmap(targetInfo);
        if (target.GetPixels() == IntPtr.Zero)
        {
            target.Dispose();
            throw InvalidImage();
        }

        try
        {
            using var sourceImage = SKImage.FromPixels(source) ?? throw InvalidImage();
            using var canvas = new SKCanvas(target);
            canvas.Clear(alphaType == SKAlphaType.Opaque ? SKColors.Black : SKColors.Transparent);
            if (targetWidth != orientedWidth || targetHeight != orientedHeight)
                canvas.Scale((float)targetWidth / orientedWidth, (float)targetHeight / orientedHeight);
            ApplyOriginTransform(canvas, origin, source.Width, source.Height);
            var sampling = targetWidth < orientedWidth || targetHeight < orientedHeight
                ? new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.Linear)
                : SKSamplingOptions.Default;
            canvas.DrawImage(sourceImage, SKPoint.Empty, sampling);
            canvas.Flush();
            return target;
        }
        catch
        {
            target.Dispose();
            throw;
        }
    }

    private static void DropAlphaInPlace(SKBitmap bitmap, bool unpremultiply)
    {
        var span = bitmap.GetPixelSpan();
        var rowBytes = bitmap.RowBytes;
        var rowPixelBytes = bitmap.Width * 4;
        for (var y = 0; y < bitmap.Height; y++)
        {
            var row = span.Slice(y * rowBytes, rowPixelBytes);
            for (var i = 0; i < row.Length; i += 4)
            {
                if (unpremultiply)
                {
                    var alpha = row[i + 3];
                    if (alpha == 0)
                    {
                        row[i] = 0;
                        row[i + 1] = 0;
                        row[i + 2] = 0;
                    }
                    else if (alpha < byte.MaxValue)
                    {
                        row[i] = (byte)Math.Min(byte.MaxValue, (row[i] * 255 + (alpha / 2)) / alpha);
                        row[i + 1] = (byte)Math.Min(byte.MaxValue, (row[i + 1] * 255 + (alpha / 2)) / alpha);
                        row[i + 2] = (byte)Math.Min(byte.MaxValue, (row[i + 2] * 255 + (alpha / 2)) / alpha);
                    }
                }
                row[i + 3] = byte.MaxValue;
            }
        }
    }

    private static SKEncodedOrigin TryReadPngExifOrigin(ReadOnlySpan<byte> bytes)
    {
        ReadOnlySpan<byte> signature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        if (bytes.Length < signature.Length || !bytes[..signature.Length].SequenceEqual(signature))
            return SKEncodedOrigin.TopLeft;

        var offset = signature.Length;
        while (offset + 12 <= bytes.Length)
        {
            var chunkLength = BinaryPrimitives.ReadUInt32BigEndian(bytes.Slice(offset, 4));
            var chunkType = bytes.Slice(offset + 4, 4);
            var dataOffset = offset + 8;
            if (chunkLength > (uint)(bytes.Length - dataOffset - 4))
                break;

            if (chunkType.SequenceEqual("eXIf"u8))
                return TryReadExifOrientation(bytes.Slice(dataOffset, (int)chunkLength));
            if (chunkType.SequenceEqual("IEND"u8))
                break;

            offset = dataOffset + (int)chunkLength + 4;
        }

        return SKEncodedOrigin.TopLeft;
    }

    private static SKEncodedOrigin TryReadExifOrientation(ReadOnlySpan<byte> payload)
    {
        if (payload.Length >= 6 && payload[..6].SequenceEqual("Exif\0\0"u8))
            payload = payload[6..];
        if (payload.Length < 8)
            return SKEncodedOrigin.TopLeft;

        bool bigEndian;
        if (payload[0] == (byte)'M' && payload[1] == (byte)'M')
            bigEndian = true;
        else if (payload[0] == (byte)'I' && payload[1] == (byte)'I')
            bigEndian = false;
        else
            return SKEncodedOrigin.TopLeft;

        if (ReadUInt16(payload.Slice(2, 2), bigEndian) != 42)
            return SKEncodedOrigin.TopLeft;

        var ifdOffset = ReadUInt32(payload.Slice(4, 4), bigEndian);
        if (ifdOffset > (uint)(payload.Length - 2))
            return SKEncodedOrigin.TopLeft;

        var count = ReadUInt16(payload.Slice((int)ifdOffset, 2), bigEndian);
        var entryPos = (int)ifdOffset + 2;
        for (var i = 0; i < count && entryPos + 12 <= payload.Length; i++, entryPos += 12)
        {
            if (ReadUInt16(payload.Slice(entryPos, 2), bigEndian) != 0x0112)
                continue;
            var type = ReadUInt16(payload.Slice(entryPos + 2, 2), bigEndian);
            var valueCount = ReadUInt32(payload.Slice(entryPos + 4, 4), bigEndian);
            if (type != 3 || valueCount < 1)
                return SKEncodedOrigin.TopLeft;
            var orientation = ReadUInt16(payload.Slice(entryPos + 8, 2), bigEndian);
            return orientation is >= 1 and <= 8 ? (SKEncodedOrigin)orientation : SKEncodedOrigin.TopLeft;
        }

        return SKEncodedOrigin.TopLeft;
    }

    private static ushort ReadUInt16(ReadOnlySpan<byte> bytes, bool bigEndian) =>
        bigEndian ? BinaryPrimitives.ReadUInt16BigEndian(bytes) : BinaryPrimitives.ReadUInt16LittleEndian(bytes);

    private static uint ReadUInt32(ReadOnlySpan<byte> bytes, bool bigEndian) =>
        bigEndian ? BinaryPrimitives.ReadUInt32BigEndian(bytes) : BinaryPrimitives.ReadUInt32LittleEndian(bytes);

    private static bool SwapsDimensions(SKEncodedOrigin origin) => origin is
        SKEncodedOrigin.LeftTop or
        SKEncodedOrigin.RightTop or
        SKEncodedOrigin.RightBottom or
        SKEncodedOrigin.LeftBottom;

    private static (int Width, int Height) ScaleToFit(int width, int height, int maxDimension)
    {
        if (width <= maxDimension && height <= maxDimension) return (width, height);
        var scale = Math.Min((double)maxDimension / width, (double)maxDimension / height);
        return (
            Math.Clamp((int)Math.Round(width * scale), 1, maxDimension),
            Math.Clamp((int)Math.Round(height * scale), 1, maxDimension));
    }

    private static void ApplyOriginTransform(SKCanvas canvas, SKEncodedOrigin origin, int sourceWidth, int sourceHeight)
    {
        switch (origin)
        {
            case SKEncodedOrigin.TopRight:
                canvas.Translate(sourceWidth, 0);
                canvas.Scale(-1, 1);
                break;
            case SKEncodedOrigin.BottomRight:
                canvas.Translate(sourceWidth, sourceHeight);
                canvas.RotateDegrees(180);
                break;
            case SKEncodedOrigin.BottomLeft:
                canvas.Translate(0, sourceHeight);
                canvas.Scale(1, -1);
                break;
            case SKEncodedOrigin.LeftTop:
                canvas.Scale(-1, 1);
                canvas.RotateDegrees(90);
                break;
            case SKEncodedOrigin.RightTop:
                canvas.Translate(sourceHeight, 0);
                canvas.RotateDegrees(90);
                break;
            case SKEncodedOrigin.RightBottom:
                canvas.Translate(sourceHeight, sourceWidth);
                canvas.Scale(-1, 1);
                canvas.RotateDegrees(270);
                break;
            case SKEncodedOrigin.LeftBottom:
                canvas.Translate(0, sourceWidth);
                canvas.RotateDegrees(270);
                break;
        }
    }

    private static PhotoImportException InvalidImage() =>
        new("invalid_image", "The downloaded data is not a valid supported image.");

    public static Uri ValidateUri(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https") || uri.UserInfo.Length > 0 || uri.Port is not (-1 or 80 or 443))
            throw new PhotoImportException("invalid_photo_url", "Image URLs must use HTTP or HTTPS on port 80 or 443 and must not contain credentials.");
        if (uri.HostNameType == UriHostNameType.Dns && string.IsNullOrWhiteSpace(uri.DnsSafeHost))
            throw new PhotoImportException("invalid_photo_url", "The image URL host is invalid.");
        if (IPAddress.TryParse(uri.Host, out var address) && !IsPublic(address))
            throw new PhotoImportException("invalid_photo_url", "Private and local image URLs are not allowed.");
        return uri;
    }

    public static bool IsPublic(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6) return IsPublic(address.MapToIPv4());
        var bytes = address.GetAddressBytes();
        if (address.AddressFamily == AddressFamily.InterNetwork)
            return IsPublicIPv4(bytes);
        if (address.AddressFamily != AddressFamily.InterNetworkV6) return false;

        // Public IPv6 unicast allocations currently live in 2000::/3. Keep
        // transition, documentation and other special-purpose blocks closed.
        if ((bytes[0] & 0xe0) != 0x20) return false;
        return !(
            IsPrefix(bytes, [0x20, 0x01, 0x00], 23) ||       // IETF protocol assignments
            IsPrefix(bytes, [0x20, 0x01, 0x0d, 0xb8], 32) || // documentation
            IsPrefix(bytes, [0x20, 0x02], 16) ||             // 6to4 embeds IPv4
            IsPrefix(bytes, [0x3f, 0xff, 0x00], 20));              // documentation
    }

    private static bool IsPublicIPv4(ReadOnlySpan<byte> bytes)
    {
        return !(
            bytes[0] is 0 or 10 or 127 ||
            bytes[0] == 100 && (bytes[1] & 0xc0) == 0x40 || // carrier-grade NAT
            bytes[0] == 169 && bytes[1] == 254 ||
            bytes[0] == 172 && bytes[1] is >= 16 and <= 31 ||
            bytes[0] == 192 && bytes[1] == 0 && bytes[2] == 0 ||
            bytes[0] == 192 && bytes[1] == 0 && bytes[2] == 2 ||
            bytes[0] == 192 && bytes[1] == 31 && bytes[2] == 196 ||
            bytes[0] == 192 && bytes[1] == 52 && bytes[2] == 193 ||
            bytes[0] == 192 && bytes[1] == 88 && bytes[2] == 99 ||
            bytes[0] == 192 && bytes[1] == 168 ||
            bytes[0] == 192 && bytes[1] == 175 && bytes[2] == 48 ||
            bytes[0] == 198 && bytes[1] is 18 or 19 ||
            bytes[0] == 198 && bytes[1] == 51 && bytes[2] == 100 ||
            bytes[0] == 203 && bytes[1] == 0 && bytes[2] == 113 ||
            bytes[0] >= 224);
    }

    private static bool IsPrefix(ReadOnlySpan<byte> address, ReadOnlySpan<byte> prefix, int prefixLength)
    {
        var fullBytes = prefixLength / 8;
        if (!address[..fullBytes].SequenceEqual(prefix[..fullBytes])) return false;
        var remainingBits = prefixLength % 8;
        if (remainingBits == 0) return true;
        var mask = (byte)(0xff << (8 - remainingBits));
        return (address[fullBytes] & mask) == (prefix[fullBytes] & mask);
    }

    private static async Task<SKData> ReadBoundedDataAsync(Stream source, CancellationToken cancellationToken)
    {
        await using var result = new MemoryStream();
        var rented = ArrayPool<byte>.Shared.Rent(81920);
        try
        {
            while (true)
            {
                var remaining = MaxDownloadBytes - result.Length;
                var count = (int)Math.Min(rented.Length, remaining + 1);
                var read = await source.ReadAsync(rented.AsMemory(0, count), cancellationToken);
                if (read == 0) break;
                if (read > remaining) throw new PhotoImportException("too_large", "The image source is larger than 10 MB.");
                await result.WriteAsync(rented.AsMemory(0, read), cancellationToken);
            }
            if (result.Length == 0) throw InvalidImage();
            ReadOnlySpan<byte> bytes = result.TryGetBuffer(out var segment)
                ? segment.AsSpan()
                : result.ToArray();
            return SKData.CreateCopy(bytes);
        }
        finally { ArrayPool<byte>.Shared.Return(rented); }
    }
}
