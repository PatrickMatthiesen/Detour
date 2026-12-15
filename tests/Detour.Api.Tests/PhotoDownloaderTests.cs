using System.Buffers.Binary;
using System.Net;
using System.Text;
using SkiaSharp;

namespace Detour.Api.Tests;

public sealed class PhotoDownloaderTests
{
    private const string TinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    [Theory]
    [InlineData("0.0.0.1")]
    [InlineData("10.0.0.1")]
    [InlineData("100.64.0.1")]
    [InlineData("127.0.0.1")]
    [InlineData("169.254.169.254")]
    [InlineData("172.31.255.255")]
    [InlineData("192.0.0.1")]
    [InlineData("192.31.196.1")]
    [InlineData("192.168.1.1")]
    [InlineData("198.18.0.1")]
    [InlineData("203.0.113.1")]
    [InlineData("224.0.0.1")]
    [InlineData("::1")]
    [InlineData("::ffff:127.0.0.1")]
    [InlineData("64:ff9b::7f00:1")]
    [InlineData("64:ff9b:1::808:808")]
    [InlineData("fec0::1")]
    [InlineData("ff02::1")]
    [InlineData("2001:db8::1")]
    [InlineData("2002:808:808::1")]
    public void Special_purpose_addresses_are_not_public(string value)
        => Assert.False(PhotoDownloader.IsPublic(IPAddress.Parse(value)));

    [Theory]
    [InlineData("1.1.1.1")]
    [InlineData("8.8.8.8")]
    [InlineData("2001:4860:4860::8888")]
    [InlineData("2606:4700:4700::1111")]
    [InlineData("::ffff:8.8.8.8")]
    public void Global_unicast_addresses_are_public(string value)
        => Assert.True(PhotoDownloader.IsPublic(IPAddress.Parse(value)));

    [Fact]
    public async Task Normalization_decodes_only_the_first_animation_frame()
    {
        var gif = CreateTwoFrameRedThenBlueGif();
        using (var inputData = SKData.CreateCopy(gif))
        using (var inputCodec = SKCodec.Create(inputData))
        {
            Assert.NotNull(inputCodec);
            Assert.Equal(SKEncodedImageFormat.Gif, inputCodec.EncodedFormat);
            Assert.Equal(2, inputCodec.FrameCount);
        }

        await using var input = new MemoryStream(gif);
        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        Assert.Equal("image/jpeg", normalized.ContentType);
        using var outputData = SKData.CreateCopy(outputBytes);
        using var outputCodec = SKCodec.Create(outputData);
        Assert.NotNull(outputCodec);
        Assert.Equal(SKEncodedImageFormat.Jpeg, outputCodec.EncodedFormat);
        Assert.True(outputCodec.FrameCount <= 1);

        using var output = SKBitmap.Decode(outputBytes);
        Assert.NotNull(output);
        Assert.Equal(2, output.Width);
        Assert.Equal(2, output.Height);
        var pixel = output.GetPixel(0, 0);
        Assert.True(pixel.Red > pixel.Blue, $"Expected first (red) frame, got RGB({pixel.Red},{pixel.Green},{pixel.Blue})");
    }

    [Fact]
    public async Task Oversized_dimensions_are_rejected_before_pixel_decode()
    {
        await using var input = new MemoryStream(PngWithDimensions(10_000, 5_000));

        var error = await Assert.ThrowsAsync<PhotoImportException>(() =>
            PhotoDownloader.NormalizeAsync(input, CancellationToken.None));

        Assert.Equal("too_large", error.Code);
        Assert.Contains("dimensions", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Compressed_input_over_ten_megabytes_is_rejected()
    {
        await using var input = new MemoryStream(new byte[PhotoDownloader.MaxDownloadBytes + 1]);

        var error = await Assert.ThrowsAsync<PhotoImportException>(() =>
            PhotoDownloader.NormalizeAsync(input, CancellationToken.None));

        Assert.Equal("too_large", error.Code);
        Assert.Contains("larger than 10 MB", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Normalization_has_an_independent_timeout()
    {
        await using var input = new NeverEndingStream();

        var error = await Assert.ThrowsAsync<TimeoutException>(() =>
            PhotoDownloader.NormalizeAsync(input, TimeSpan.FromMilliseconds(25), CancellationToken.None));

        Assert.Contains("timed out", error.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Caller_cancellation_is_preserved()
    {
        await using var input = new NeverEndingStream();
        using var cancellation = new CancellationTokenSource(TimeSpan.FromMilliseconds(25));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            PhotoDownloader.NormalizeAsync(input, TimeSpan.FromSeconds(5), cancellation.Token));
    }

    [Fact]
    public async Task Valid_image_is_normalized_to_jpeg()
    {
        await using var input = new MemoryStream(Convert.FromBase64String(TinyPng));

        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);

        Assert.Equal("image/jpeg", normalized.ContentType);
        Assert.True(normalized.Length > 0);
    }

    [Theory]
    [InlineData(SKEncodedImageFormat.Png)]
    [InlineData(SKEncodedImageFormat.Jpeg)]
    [InlineData(SKEncodedImageFormat.Webp)]
    public async Task Supported_image_formats_normalize_to_jpeg(SKEncodedImageFormat format)
    {
        var source = EncodeSolidColor(32, 24, SKColors.ForestGreen, format);
        await using var input = new MemoryStream(source);

        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        Assert.Equal("image/jpeg", normalized.ContentType);
        using var outputData = SKData.CreateCopy(outputBytes);
        using var codec = SKCodec.Create(outputData);
        Assert.NotNull(codec);
        Assert.Equal(SKEncodedImageFormat.Jpeg, codec.EncodedFormat);
        Assert.Equal(32, codec.Info.Width);
        Assert.Equal(24, codec.Info.Height);
    }

    [Theory]
    [InlineData(1, 32, 16, 'R', 'G', 'B', 'Y')] // TopLeft
    [InlineData(2, 32, 16, 'G', 'R', 'Y', 'B')] // TopRight (flip horizontal)
    [InlineData(3, 32, 16, 'Y', 'B', 'G', 'R')] // BottomRight (rotate 180)
    [InlineData(4, 32, 16, 'B', 'Y', 'R', 'G')] // BottomLeft (flip vertical)
    [InlineData(5, 16, 32, 'R', 'B', 'G', 'Y')] // LeftTop (transpose)
    [InlineData(6, 16, 32, 'B', 'R', 'Y', 'G')] // RightTop (rotate 90 CW)
    [InlineData(7, 16, 32, 'Y', 'G', 'B', 'R')] // RightBottom (transverse)
    [InlineData(8, 16, 32, 'G', 'Y', 'R', 'B')] // LeftBottom (rotate 270 CW)
    public async Task Exif_orientation_is_applied_and_metadata_is_stripped(
        ushort orientation,
        int expectedWidth,
        int expectedHeight,
        char expectedTopLeft,
        char expectedTopRight,
        char expectedBottomLeft,
        char expectedBottomRight)
    {
        var rawJpeg = CreateFourQuadrantImage(32, 16, SKEncodedImageFormat.Jpeg);
        var withMetadata = InjectExifXmpIptc(rawJpeg, orientation);
        var inputLatin1 = Encoding.Latin1.GetString(withMetadata);
        Assert.Contains("SecretCamera", inputLatin1, StringComparison.Ordinal);
        Assert.Contains("SecretXmp", inputLatin1, StringComparison.Ordinal);
        Assert.Contains("SecretIptc", inputLatin1, StringComparison.Ordinal);
        var inputMarkers = JpegMarkers(withMetadata);
        Assert.Contains((byte)0xE1, inputMarkers);
        Assert.Contains((byte)0xED, inputMarkers);
        using (var inputData = SKData.CreateCopy(withMetadata))
        using (var inputCodec = SKCodec.Create(inputData))
        {
            Assert.NotNull(inputCodec);
            Assert.Equal((SKEncodedOrigin)orientation, inputCodec.EncodedOrigin);
        }

        await using var input = new MemoryStream(withMetadata);
        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        Assert.Equal("image/jpeg", normalized.ContentType);
        using var outputData = SKData.CreateCopy(outputBytes);
        using var outputCodec = SKCodec.Create(outputData);
        Assert.NotNull(outputCodec);
        Assert.Equal(SKEncodedImageFormat.Jpeg, outputCodec.EncodedFormat);
        Assert.Equal(SKEncodedOrigin.TopLeft, outputCodec.EncodedOrigin);
        Assert.Equal(expectedWidth, outputCodec.Info.Width);
        Assert.Equal(expectedHeight, outputCodec.Info.Height);

        using var bitmap = SKBitmap.Decode(outputBytes);
        Assert.NotNull(bitmap);
        Assert.Equal(expectedTopLeft, ClassifyColor(bitmap.GetPixel(3, 3)));
        Assert.Equal(expectedTopRight, ClassifyColor(bitmap.GetPixel(expectedWidth - 4, 3)));
        Assert.Equal(expectedBottomLeft, ClassifyColor(bitmap.GetPixel(3, expectedHeight - 4)));
        Assert.Equal(expectedBottomRight, ClassifyColor(bitmap.GetPixel(expectedWidth - 4, expectedHeight - 4)));

        var latin1 = Encoding.Latin1.GetString(outputBytes);
        Assert.DoesNotContain("SecretCamera", latin1, StringComparison.Ordinal);
        Assert.DoesNotContain("SecretXmp", latin1, StringComparison.Ordinal);
        Assert.DoesNotContain("SecretIptc", latin1, StringComparison.Ordinal);
        Assert.DoesNotContain(JpegMarkers(outputBytes), marker => marker is 0xE1 or 0xED);
    }

    [Theory]
    [InlineData(2400, 1200, 1, 1600, 800)]
    [InlineData(1200, 2400, 1, 800, 1600)]
    [InlineData(2400, 1200, 6, 800, 1600)]
    public async Task Oversized_images_are_resized_within_1600px_after_orientation(
        int width,
        int height,
        ushort orientation,
        int expectedWidth,
        int expectedHeight)
    {
        var jpeg = EncodeSolidColor(width, height, SKColors.SteelBlue, SKEncodedImageFormat.Jpeg);
        var bytes = orientation == 1 ? jpeg : InjectExifXmpIptc(jpeg, orientation);
        await using var input = new MemoryStream(bytes);

        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        using var outputData = SKData.CreateCopy(outputBytes);
        using var codec = SKCodec.Create(outputData);
        Assert.NotNull(codec);
        Assert.Equal(SKEncodedImageFormat.Jpeg, codec.EncodedFormat);
        Assert.Equal(SKEncodedOrigin.TopLeft, codec.EncodedOrigin);
        Assert.Equal(expectedWidth, codec.Info.Width);
        Assert.Equal(expectedHeight, codec.Info.Height);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Png_exif_orientation_is_applied_and_metadata_is_stripped(bool bigEndian)
    {
        var rawPng = CreateFourQuadrantImage(32, 16, SKEncodedImageFormat.Png);
        var pngWithExif = InjectPngExifChunk(rawPng, orientation: 6, bigEndian);
        Assert.Contains("SecretCamera", Encoding.Latin1.GetString(pngWithExif), StringComparison.Ordinal);

        await using var input = new MemoryStream(pngWithExif);
        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        Assert.Equal("image/jpeg", normalized.ContentType);
        using var outputData = SKData.CreateCopy(outputBytes);
        using var outputCodec = SKCodec.Create(outputData);
        Assert.NotNull(outputCodec);
        Assert.Equal(SKEncodedImageFormat.Jpeg, outputCodec.EncodedFormat);
        Assert.Equal(SKEncodedOrigin.TopLeft, outputCodec.EncodedOrigin);
        Assert.Equal(16, outputCodec.Info.Width);
        Assert.Equal(32, outputCodec.Info.Height);

        using var bitmap = SKBitmap.Decode(outputBytes);
        Assert.NotNull(bitmap);
        Assert.Equal('B', ClassifyColor(bitmap.GetPixel(3, 3)));
        Assert.Equal('R', ClassifyColor(bitmap.GetPixel(12, 3)));
        Assert.Equal('Y', ClassifyColor(bitmap.GetPixel(3, 28)));
        Assert.Equal('G', ClassifyColor(bitmap.GetPixel(12, 28)));
        Assert.DoesNotContain("SecretCamera", Encoding.Latin1.GetString(outputBytes), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Bmp_uploads_are_normalized_to_jpeg()
    {
        await using var input = new MemoryStream(CreateMinimalBmp());

        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        Assert.Equal("image/jpeg", normalized.ContentType);
        using var outputData = SKData.CreateCopy(outputBytes);
        using var codec = SKCodec.Create(outputData);
        Assert.NotNull(codec);
        Assert.Equal(SKEncodedImageFormat.Jpeg, codec.EncodedFormat);
        Assert.Equal(1, codec.Info.Width);
        Assert.Equal(1, codec.Info.Height);
    }

    [Theory]
    [InlineData(32, 32, 32, 32)]
    [InlineData(2000, 2000, 1600, 1600)]
    public async Task Semi_transparent_png_preserves_rgb_values_when_dropping_alpha(
        int width,
        int height,
        int expectedWidth,
        int expectedHeight)
    {
        var png = EncodeSolidColor(width, height, new SKColor(239, 161, 79, 128), SKEncodedImageFormat.Png, SKAlphaType.Unpremul);
        await using var input = new MemoryStream(png);

        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        using var bitmap = SKBitmap.Decode(outputBytes);
        Assert.NotNull(bitmap);
        Assert.Equal(expectedWidth, bitmap.Width);
        Assert.Equal(expectedHeight, bitmap.Height);
        var pixel = bitmap.GetPixel(expectedWidth / 2, expectedHeight / 2);
        Assert.InRange(pixel.Red, 225, 250);
        Assert.InRange(pixel.Green, 148, 174);
        Assert.InRange(pixel.Blue, 66, 92);
    }

    [Fact]
    public async Task Resizing_mixed_alpha_png_does_not_bleed_fully_transparent_rgb()
    {
        // Alternating opaque red and fully transparent blue pixels must resize to red, not purple.
        const int size = 2000;
        using var sourceBitmap = new SKBitmap(size, size, SKColorType.Rgba8888, SKAlphaType.Unpremul);
        var span = sourceBitmap.GetPixelSpan();
        for (var y = 0; y < size; y++)
        {
            var rowOffset = y * sourceBitmap.RowBytes;
            for (var x = 0; x < size; x++)
            {
                var offset = rowOffset + x * 4;
                if (((x + y) & 1) == 0)
                {
                    span[offset] = 255;
                    span[offset + 1] = 0;
                    span[offset + 2] = 0;
                    span[offset + 3] = 255;
                }
                else
                {
                    span[offset] = 0;
                    span[offset + 1] = 0;
                    span[offset + 2] = 255;
                    span[offset + 3] = 0;
                }
            }
        }

        using var sourceImage = SKImage.FromBitmap(sourceBitmap);
        using var encoded = sourceImage.Encode(SKEncodedImageFormat.Png, 100);
        Assert.NotNull(encoded);

        await using var input = new MemoryStream(encoded.ToArray());
        using var normalized = await PhotoDownloader.NormalizeAsync(input, CancellationToken.None);
        var outputBytes = await ReadAllBytesAsync(normalized.Content);

        using var output = SKBitmap.Decode(outputBytes);
        Assert.NotNull(output);
        Assert.Equal(1600, output.Width);
        Assert.Equal(1600, output.Height);
        var pixel = output.GetPixel(800, 800);
        Assert.InRange(pixel.Red, 225, 255);
        Assert.InRange(pixel.Green, 0, 25);
        Assert.InRange(pixel.Blue, 0, 25);
    }

    [Fact]
    public async Task Cancellation_and_timeout_during_processing_do_not_return_success()
    {
        var largePng = EncodeNoisyPng(1600, 1600);

        using (var preCancelled = new CancellationTokenSource())
        {
            preCancelled.Cancel();
            await using var input = new MemoryStream(Convert.FromBase64String(TinyPng));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                PhotoDownloader.NormalizeAsync(input, TimeSpan.FromSeconds(5), preCancelled.Token));
        }

        using (var cancelAfterRead = new CancellationTokenSource())
        {
            await using var input = new CancelOnEofStream(Convert.FromBase64String(TinyPng), cancelAfterRead);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                PhotoDownloader.NormalizeAsync(input, TimeSpan.FromSeconds(5), cancelAfterRead.Token));
        }

        using (var cancelDuringEncode = new CancellationTokenSource(TimeSpan.FromMilliseconds(1)))
        {
            await using var input = new MemoryStream(largePng);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                PhotoDownloader.NormalizeAsync(input, TimeSpan.FromSeconds(30), cancelDuringEncode.Token));
        }

        await using (var input = new MemoryStream(largePng))
        {
            var error = await Assert.ThrowsAsync<TimeoutException>(() =>
                PhotoDownloader.NormalizeAsync(input, TimeSpan.FromMilliseconds(1), CancellationToken.None));
            Assert.Contains("timed out", error.Message, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task Invalid_and_truncated_images_are_rejected_with_invalid_image_diagnostic()
    {
        var validPng = EncodeSolidColor(64, 64, SKColors.CornflowerBlue, SKEncodedImageFormat.Png);
        var truncatedPng = validPng[..(validPng.Length / 2)];
        var cases = new[]
        {
            Array.Empty<byte>(),
            Encoding.UTF8.GetBytes("not an image"),
            truncatedPng
        };

        foreach (var payload in cases)
        {
            await using var input = new MemoryStream(payload);
            var error = await Assert.ThrowsAsync<PhotoImportException>(() =>
                PhotoDownloader.NormalizeAsync(input, CancellationToken.None));

            Assert.Equal("invalid_image", error.Code);
            Assert.Contains("not a valid supported image", error.Message, StringComparison.OrdinalIgnoreCase);
        }
    }

    private static async Task<byte[]> ReadAllBytesAsync(Stream stream)
    {
        using var copy = new MemoryStream();
        await stream.CopyToAsync(copy);
        return copy.ToArray();
    }

    private static byte[] EncodeSolidColor(
        int width,
        int height,
        SKColor color,
        SKEncodedImageFormat format,
        SKAlphaType alphaType = SKAlphaType.Opaque)
    {
        using var bitmap = new SKBitmap(width, height, SKColorType.Rgba8888, alphaType);
        bitmap.Erase(color);
        using var image = SKImage.FromBitmap(bitmap);
        using var encoded = image.Encode(format, 95);
        Assert.NotNull(encoded);
        return encoded.ToArray();
    }

    private static byte[] EncodeNoisyPng(int width, int height)
    {
        using var bitmap = new SKBitmap(width, height, SKColorType.Rgba8888, SKAlphaType.Opaque);
        var span = bitmap.GetPixelSpan();
        var state = 0x12345678u;
        for (var i = 0; i < span.Length; i += 4)
        {
            state = state * 1664525u + 1013904223u;
            span[i] = (byte)(state >> 24);
            span[i + 1] = (byte)(state >> 16);
            span[i + 2] = (byte)(state >> 8);
            span[i + 3] = byte.MaxValue;
        }
        using var image = SKImage.FromBitmap(bitmap);
        using var encoded = image.Encode(SKEncodedImageFormat.Png, 100);
        Assert.NotNull(encoded);
        return encoded.ToArray();
    }

    private static byte[] CreateFourQuadrantImage(int width, int height, SKEncodedImageFormat format)
    {
        using var bitmap = new SKBitmap(width, height, SKColorType.Rgba8888, SKAlphaType.Opaque);
        using var canvas = new SKCanvas(bitmap);
        var halfW = width / 2;
        var halfH = height / 2;
        using var red = new SKPaint { Color = new SKColor(235, 25, 25) };
        using var green = new SKPaint { Color = new SKColor(25, 220, 25) };
        using var blue = new SKPaint { Color = new SKColor(25, 25, 235) };
        using var yellow = new SKPaint { Color = new SKColor(240, 235, 25) };
        canvas.DrawRect(0, 0, halfW, halfH, red);
        canvas.DrawRect(halfW, 0, halfW, halfH, green);
        canvas.DrawRect(0, halfH, halfW, halfH, blue);
        canvas.DrawRect(halfW, halfH, halfW, halfH, yellow);
        canvas.Flush();

        using var image = SKImage.FromBitmap(bitmap);
        using var encoded = image.Encode(format, 100);
        Assert.NotNull(encoded);
        return encoded.ToArray();
    }

    private static char ClassifyColor(SKColor pixel)
    {
        if (pixel.Red > 160 && pixel.Green > 160 && pixel.Blue < 100) return 'Y';
        if (pixel.Red > 160 && pixel.Green < 100 && pixel.Blue < 100) return 'R';
        if (pixel.Green > 160 && pixel.Red < 100 && pixel.Blue < 100) return 'G';
        if (pixel.Blue > 160 && pixel.Red < 100 && pixel.Green < 100) return 'B';
        throw new Xunit.Sdk.XunitException($"Unexpected corner color RGB({pixel.Red},{pixel.Green},{pixel.Blue})");
    }

    private static byte[] InjectExifXmpIptc(byte[] jpeg, ushort orientation)
    {
        Assert.True(jpeg.Length > 2 && jpeg[0] == 0xFF && jpeg[1] == 0xD8);
        using var output = new MemoryStream();
        output.Write(jpeg, 0, 2);

        WriteJpegSegment(output, 0xE1, BuildJpegExifPayload(orientation));
        WriteJpegSegment(output, 0xE1, BuildXmpPayload());
        WriteJpegSegment(output, 0xED, BuildIptcPayload());

        output.Write(jpeg, 2, jpeg.Length - 2);
        return output.ToArray();
    }

    private static byte[] InjectPngExifChunk(byte[] png, ushort orientation, bool bigEndian)
    {
        // Insert eXIf chunk immediately after PNG signature (8) + IHDR chunk (25).
        const int insertOffset = 8 + 25;
        var tiff = BuildTiffExif(orientation, bigEndian);
        using var output = new MemoryStream();
        output.Write(png, 0, insertOffset);

        Span<byte> lengthBytes = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(lengthBytes, tiff.Length);
        output.Write(lengthBytes);

        var chunkTypeAndData = new byte[4 + tiff.Length];
        "eXIf"u8.CopyTo(chunkTypeAndData);
        tiff.CopyTo(chunkTypeAndData, 4);
        output.Write(chunkTypeAndData);

        Span<byte> crcBytes = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(crcBytes, Crc32(chunkTypeAndData));
        output.Write(crcBytes);

        output.Write(png, insertOffset, png.Length - insertOffset);
        return output.ToArray();
    }

    private static void WriteJpegSegment(Stream output, byte marker, byte[] payload)
    {
        output.WriteByte(0xFF);
        output.WriteByte(marker);
        Span<byte> length = stackalloc byte[2];
        BinaryPrimitives.WriteUInt16BigEndian(length, checked((ushort)(payload.Length + 2)));
        output.Write(length);
        output.Write(payload);
    }

    private static byte[] BuildJpegExifPayload(ushort orientation)
    {
        var tiff = BuildTiffExif(orientation, bigEndian: true);
        var payload = new byte[6 + tiff.Length];
        "Exif\0\0"u8.CopyTo(payload);
        tiff.CopyTo(payload, 6);
        return payload;
    }

    private static byte[] BuildTiffExif(ushort orientation, bool bigEndian)
    {
        var make = Encoding.ASCII.GetBytes("SecretCamera\0");
        using var stream = new MemoryStream();
        if (bigEndian)
            stream.Write([0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08]);
        else
            stream.Write([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00]);

        Span<byte> buf = stackalloc byte[12];
        WriteUInt16(buf[..2], 2, bigEndian);
        stream.Write(buf[..2]);

        // Tag 0x010F (Make), ASCII (2), count = make.Length, offset = 8 + 2 + 2*12 + 4 = 38
        WriteUInt16(buf[0..2], 0x010F, bigEndian);
        WriteUInt16(buf[2..4], 2, bigEndian);
        WriteUInt32(buf[4..8], (uint)make.Length, bigEndian);
        WriteUInt32(buf[8..12], 38, bigEndian);
        stream.Write(buf);

        // Tag 0x0112 (Orientation), SHORT (3), count = 1, left-justified 16-bit value
        WriteUInt16(buf[0..2], 0x0112, bigEndian);
        WriteUInt16(buf[2..4], 3, bigEndian);
        WriteUInt32(buf[4..8], 1, bigEndian);
        WriteUInt16(buf[8..10], orientation, bigEndian);
        WriteUInt16(buf[10..12], 0, bigEndian);
        stream.Write(buf);

        stream.Write([0x00, 0x00, 0x00, 0x00]);
        stream.Write(make);
        return stream.ToArray();
    }

    private static byte[] BuildXmpPayload() => Encoding.UTF8.GetBytes(
        "http://ns.adobe.com/xap/1.0/\0" +
        """<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>""" +
        """<x:xmpmeta xmlns:x="adobe:ns:meta/">""" +
        """<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">""" +
        """<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>SecretXmp</dc:creator></rdf:Description>""" +
        """</rdf:RDF></x:xmpmeta><?xpacket end="w"?>""");

    private static byte[] BuildIptcPayload()
    {
        var byline = Encoding.ASCII.GetBytes("SecretIptc");
        using var stream = new MemoryStream();
        stream.Write("Photoshop 3.0\0"u8);
        // 8BIM resource block 0x0404 (IPTC-NAA), empty Pascal name (padded to 2 bytes)
        stream.Write("8BIM"u8);
        stream.Write([0x04, 0x04, 0x00, 0x00]);
        var iimLength = 5 + byline.Length;
        Span<byte> len = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(len, iimLength);
        stream.Write(len);
        // IPTC IIM dataset: marker 0x1C, record 2 (Application), dataset 80 (By-line)
        stream.Write([0x1C, 0x02, 0x50]);
        BinaryPrimitives.WriteUInt16BigEndian(len[..2], checked((ushort)byline.Length));
        stream.Write(len[..2]);
        stream.Write(byline);
        if ((iimLength & 1) == 1) stream.WriteByte(0);
        return stream.ToArray();
    }

    private static void WriteUInt16(Span<byte> destination, ushort value, bool bigEndian)
    {
        if (bigEndian) BinaryPrimitives.WriteUInt16BigEndian(destination, value);
        else BinaryPrimitives.WriteUInt16LittleEndian(destination, value);
    }

    private static void WriteUInt32(Span<byte> destination, uint value, bool bigEndian)
    {
        if (bigEndian) BinaryPrimitives.WriteUInt32BigEndian(destination, value);
        else BinaryPrimitives.WriteUInt32LittleEndian(destination, value);
    }

    private static List<byte> JpegMarkers(byte[] jpeg)
    {
        var markers = new List<byte>();
        var i = 2;
        while (i + 3 < jpeg.Length && jpeg[i] == 0xFF)
        {
            var marker = jpeg[i + 1];
            if (marker == 0xDA || marker == 0xD9) break;
            markers.Add(marker);
            var length = BinaryPrimitives.ReadUInt16BigEndian(jpeg.AsSpan(i + 2, 2));
            if (length < 2) break;
            i += 2 + length;
        }
        return markers;
    }

    private static byte[] CreateTwoFrameRedThenBlueGif() =>
    [
        // Header: GIF89a
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
        // Logical Screen Descriptor: 2x2, 2-color global color table
        0x02, 0x00, 0x02, 0x00, 0x80, 0x00, 0x00,
        // Global Color Table: [0] = Red, [1] = Blue
        0xFF, 0x00, 0x00, 0x00, 0x00, 0xFF,
        // Frame 1 (Red): Graphic Control Extension + Image Descriptor + LZW data
        0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00,
        0x2C, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00,
        0x02, 0x03, 0x04, 0x00, 0x05, 0x00,
        // Frame 2 (Blue): Graphic Control Extension + Image Descriptor + LZW data
        0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00,
        0x2C, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00,
        0x02, 0x03, 0x4C, 0x12, 0x05, 0x00,
        // Trailer
        0x3B
    ];

    private static byte[] CreateMinimalBmp() =>
    [
        // BITMAPFILEHEADER (14 bytes)
        0x42, 0x4D, 0x3A, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x36, 0x00, 0x00, 0x00,
        // BITMAPINFOHEADER (40 bytes): 1x1 24bpp
        0x28, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x18, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x13, 0x0B, 0x00, 0x00, 0x13, 0x0B, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        // 1 pixel BGR + 1 byte padding
        0xFF, 0x00, 0x00, 0x00
    ];

    private static byte[] PngWithDimensions(int width, int height)
    {
        var png = Convert.FromBase64String(TinyPng);
        BinaryPrimitives.WriteInt32BigEndian(png.AsSpan(16, 4), width);
        BinaryPrimitives.WriteInt32BigEndian(png.AsSpan(20, 4), height);
        BinaryPrimitives.WriteUInt32BigEndian(png.AsSpan(29, 4), Crc32(png.AsSpan(12, 17)));
        return png;
    }

    private static uint Crc32(ReadOnlySpan<byte> bytes)
    {
        var crc = uint.MaxValue;
        foreach (var value in bytes)
        {
            crc ^= value;
            for (var bit = 0; bit < 8; bit++)
                crc = (crc >> 1) ^ (0xedb88320u & (uint)-(int)(crc & 1));
        }
        return ~crc;
    }

    private sealed class NeverEndingStream : Stream
    {
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            return 0;
        }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    private sealed class CancelOnEofStream(byte[] payload, CancellationTokenSource cancellation) : Stream
    {
        private int position;
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            if (position >= payload.Length)
            {
                cancellation.Cancel();
                return ValueTask.FromResult(0);
            }
            var count = Math.Min(buffer.Length, payload.Length - position);
            payload.AsSpan(position, count).CopyTo(buffer.Span);
            position += count;
            return ValueTask.FromResult(count);
        }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
