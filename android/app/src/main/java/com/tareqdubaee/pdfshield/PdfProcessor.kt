package com.tareqdubaee.pdfshield

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.io.MemoryUsageSetting
import com.tom_roush.pdfbox.multipdf.PDFMergerUtility
import com.tom_roush.pdfbox.pdmodel.PDDocument
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.math.min
import kotlin.math.sqrt

data class PickedFile(val name: String, val uri: Uri, val temporaryFile: File? = null)

data class ProcessedFile(
    val file: File,
    val displayName: String,
    val summary: String,
    val mimeType: String
)

class PdfProcessor(
    private val resolver: ContentResolver,
    context: Context,
    private val cacheDir: File
) {
    init {
        PDFBoxResourceLoader.init(context.applicationContext)
    }

    fun merge(files: List<PickedFile>, outputName: String): ProcessedFile {
        require(files.size >= 2) { "Select at least 2 PDF files to merge." }
        val sources = mutableListOf<File>()
        try {
            files.forEach { sources += copyToCache(it, ".pdf") }
            val output = outputFile(outputName, ".pdf")
            val merger = PDFMergerUtility()
            sources.forEach(merger::addSource)
            merger.destinationFileName = output.absolutePath
            merger.mergeDocuments(MemoryUsageSetting.setupMainMemoryOnly())
            return ProcessedFile(
                output,
                output.name,
                "Merged ${files.size} PDFs (${formatBytes(output.length())}).",
                "application/pdf"
            )
        } finally {
            sources.forEach { it.delete() }
        }
    }

    fun split(
        file: PickedFile,
        outputName: String,
        pageRange: String,
        splitEveryPage: Boolean
    ): ProcessedFile {
        val source = copyToCache(file, ".pdf")
        try {
            PDDocument.load(source).use { document ->
                val pageCount = document.numberOfPages
                require(pageCount > 0) { "This PDF has no pages to extract." }
                val baseName = cleanName(outputName)
                if (splitEveryPage) {
                    val output = outputFile(baseName, ".zip")
                    ZipOutputStream(FileOutputStream(output)).use { zip ->
                        for (index in 0 until pageCount) {
                            val pageFile = File(cacheDir, "outputs/${baseName}_page_${index + 1}.pdf")
                            try {
                                PDDocument().use { singlePage ->
                                    singlePage.importPage(document.getPage(index))
                                    singlePage.save(pageFile)
                                }
                                zip.putNextEntry(ZipEntry("${baseName}_page_${index + 1}.pdf"))
                                pageFile.inputStream().use { it.copyTo(zip) }
                                zip.closeEntry()
                            } finally {
                                pageFile.delete()
                            }
                        }
                    }
                    return ProcessedFile(
                        output,
                        output.name,
                        "Split $pageCount pages into a ZIP archive (${formatBytes(output.length())}).",
                        "application/zip"
                    )
                }

                val indices = parsePageRanges(pageRange, pageCount)
                val output = outputFile(baseName, ".pdf")
                PDDocument().use { extracted ->
                    indices.forEach { index -> extracted.importPage(document.getPage(index)) }
                    extracted.save(output)
                }
                return ProcessedFile(
                    output,
                    output.name,
                    "Extracted ${indices.size} page(s) from $pageCount (${formatBytes(output.length())}).",
                    "application/pdf"
                )
            }
        } finally {
            source.delete()
        }
    }

    fun compress(file: PickedFile, outputName: String, targetDpi: Int, quality: Int): ProcessedFile {
        val source = copyToCache(file, ".pdf")
        val output = outputFile(outputName, ".pdf")
        val structural = File(cacheDir, "outputs/${cleanName(outputName)}_optimized.pdf")
        val raster = File(cacheDir, "outputs/${cleanName(outputName)}_raster.pdf")
        var best = source

        try {
            try {
                PDDocument.load(source).use { it.save(structural) }
                if (structural.length() < best.length()) best = structural
            } catch (_: java.io.IOException) {
                structural.delete()
            }

            rasterize(source, raster, targetDpi, quality)
            if (raster.length() < best.length()) best = raster
            best.copyTo(output, overwrite = true)
            val savedPercent = if (source.length() == 0L) 0 else
                (100 - (best.length() * 100 / source.length())).toInt().coerceAtLeast(0)
            val summary = if (best == source) {
                "Already compact (${formatBytes(source.length())}); kept the original."
            } else {
                "${formatBytes(source.length())} -> ${formatBytes(best.length())} ($savedPercent% smaller)."
            }
            return ProcessedFile(output, output.name, summary, "application/pdf")
        } finally {
            source.delete()
            structural.delete()
            raster.delete()
        }
    }

    fun imagesToPdf(
        files: List<PickedFile>,
        outputName: String,
        pageSize: String
    ): ProcessedFile {
        require(files.isNotEmpty()) { "Select at least one image." }
        val output = outputFile(outputName, ".pdf")
        PdfDocument().use { document ->
            files.forEachIndexed { index, picked ->
                val bitmap = decodeImage(picked)
                val scaled = downscale(bitmap, 2200)
                val jpegBitmap = encodeJpeg(scaled, 80)
                val pageDimensions = pageDimensions(pageSize, scaled.width, scaled.height)
                val pageInfo = PdfDocument.PageInfo.Builder(
                    pageDimensions.first,
                    pageDimensions.second,
                    index + 1
                ).create()
                val page = document.startPage(pageInfo)
                page.canvas.drawColor(android.graphics.Color.WHITE)
                val margin = if (pageSize == "FIT") 0f else 24f
                val availableWidth = pageDimensions.first - margin * 2
                val availableHeight = pageDimensions.second - margin * 2
                val scale = min(
                    availableWidth / jpegBitmap.width.toFloat(),
                    availableHeight / jpegBitmap.height.toFloat()
                )
                val width = jpegBitmap.width * scale
                val height = jpegBitmap.height * scale
                val x = (pageDimensions.first - width) / 2f
                val y = (pageDimensions.second - height) / 2f
                val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
                page.canvas.drawBitmap(jpegBitmap, null, RectF(x, y, x + width, y + height), paint)
                document.finishPage(page)
                jpegBitmap.recycle()
                if (scaled !== bitmap) scaled.recycle()
                bitmap.recycle()
            }
            FileOutputStream(output).use { document.writeTo(it) }
        }
        return ProcessedFile(
            output,
            output.name,
            "Created a PDF from ${files.size} image(s) (${formatBytes(output.length())}).",
            "application/pdf"
        )
    }

    private fun rasterize(source: File, output: File, dpi: Int, quality: Int) {
        ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
            PdfRenderer(descriptor).use { renderer ->
                PdfDocument().use { document ->
                    for (index in 0 until renderer.pageCount) {
                        renderer.openPage(index).use { page ->
                            val pageArea = page.width.toDouble() * page.height.toDouble()
                            val scale = min(
                                dpi / 72.0,
                                sqrt(MAX_PAGE_PIXELS / pageArea)
                            ).coerceAtLeast(0.1)
                            val width = (page.width * scale).toInt().coerceAtLeast(1)
                            val height = (page.height * scale).toInt().coerceAtLeast(1)
                            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                            bitmap.eraseColor(android.graphics.Color.WHITE)
                            page.render(bitmap, Rect(0, 0, width, height), null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            val compressedBitmap = encodeJpeg(bitmap, quality)
                            val info = PdfDocument.PageInfo.Builder(page.width, page.height, index + 1).create()
                            val pdfPage = document.startPage(info)
                            pdfPage.canvas.drawColor(android.graphics.Color.WHITE)
                            pdfPage.canvas.drawBitmap(
                                compressedBitmap,
                                null,
                                RectF(0f, 0f, page.width.toFloat(), page.height.toFloat()),
                                Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
                            )
                            document.finishPage(pdfPage)
                            compressedBitmap.recycle()
                            bitmap.recycle()
                        }
                    }
                    FileOutputStream(output).use { document.writeTo(it) }
                }
            }
        }
    }

    private fun parsePageRanges(value: String, pageCount: Int): List<Int> {
        val selected = sortedSetOf<Int>()
        val parts = value.split(",").map(String::trim).filter(String::isNotEmpty)
        require(parts.isNotEmpty()) { "Enter page numbers or ranges, for example 1-3, 5." }
        parts.forEach { part ->
            val range = Regex("^(\\d+)\\s*-\\s*(\\d+)$").matchEntire(part)
            if (range != null) {
                val start = range.groupValues[1].toInt()
                val end = range.groupValues[2].toInt()
                require(start >= 1 && end >= start && end <= pageCount) {
                    "Invalid range \"$part\" for a $pageCount-page PDF."
                }
                for (page in start..end) selected += page - 1
            } else {
                val page = part.toIntOrNull()
                    ?: throw IllegalArgumentException("Invalid range syntax: \"$part\".")
                require(page in 1..pageCount) { "Page $page is out of range (1-$pageCount)." }
                selected += page - 1
            }
        }
        return selected.toList()
    }

    private fun copyToCache(picked: PickedFile, suffix: String): File {
        val file = File(cacheDir, "input_${System.nanoTime()}$suffix")
        try {
            resolver.openInputStream(picked.uri)?.use { input ->
                file.outputStream().use { output -> input.copyTo(output) }
            } ?: throw IllegalArgumentException("Could not open \"${picked.name}\".")
            return file
        } catch (error: Exception) {
            file.delete()
            throw error
        }
    }

    private fun outputFile(name: String, extension: String): File {
        val directory = File(cacheDir, "outputs")
        if (!directory.exists() && !directory.mkdirs()) {
            throw IllegalStateException("Could not create the temporary output folder.")
        }
        val baseName = cleanName(name).removeSuffix(extension)
        var candidate = File(directory, "$baseName$extension")
        var suffix = 2
        while (candidate.exists()) {
            candidate = File(directory, "$baseName ($suffix)$extension")
            suffix++
        }
        return candidate
    }

    private fun cleanName(value: String): String =
        value.trim().replace(Regex("[^A-Za-z0-9._-]+"), "_")
            .trim('.', '_', '-').ifEmpty { "processed_document" }

    private fun downscale(bitmap: Bitmap, maxDimension: Int): Bitmap {
        val longest = maxOf(bitmap.width, bitmap.height)
        if (longest <= maxDimension) return bitmap
        val scale = maxDimension.toFloat() / longest
        return Bitmap.createScaledBitmap(
            bitmap,
            (bitmap.width * scale).toInt().coerceAtLeast(1),
            (bitmap.height * scale).toInt().coerceAtLeast(1),
            true
        )
    }

    private fun decodeImage(picked: PickedFile): Bitmap {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        val boundsStream = resolver.openInputStream(picked.uri)
            ?: throw IllegalArgumentException("Could not read image \"${picked.name}\".")
        boundsStream.use { BitmapFactory.decodeStream(it, null, bounds) }
        require(bounds.outWidth > 0 && bounds.outHeight > 0) {
            "Could not decode image \"${picked.name}\"."
        }
        var sampleSize = 1
        while (bounds.outWidth / sampleSize > 4000 ||
            bounds.outHeight / sampleSize > 4000 ||
            (bounds.outWidth / sampleSize).toLong() * (bounds.outHeight / sampleSize) > 8_000_000L
        ) {
            sampleSize *= 2
        }
        val options = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        return resolver.openInputStream(picked.uri)?.use {
            BitmapFactory.decodeStream(it, null, options)
        } ?: throw IllegalArgumentException("Could not decode image \"${picked.name}\".")
    }

    private fun encodeJpeg(bitmap: Bitmap, quality: Int): Bitmap {
        val bytes = ByteArrayOutputStream().use { output ->
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, output)
            output.toByteArray()
        }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            ?: throw IllegalStateException("Could not encode the image for PDF output.")
    }

    private fun pageDimensions(pageSize: String, width: Int, height: Int): Pair<Int, Int> {
        if (pageSize == "FIT") return width to height
        val (pageWidth, pageHeight) = if (pageSize == "LETTER") 612 to 792 else 595 to 842
        return pageWidth to pageHeight
    }

    private fun formatBytes(size: Long): String =
        if (size < 1024) "$size B" else String.format("%.1f MB", size / 1024.0 / 1024.0)

    private companion object {
        const val MAX_PAGE_PIXELS = 1_600_000.0
    }
}
