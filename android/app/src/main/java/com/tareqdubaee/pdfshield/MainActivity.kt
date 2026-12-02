package com.tareqdubaee.pdfshield

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

class MainActivity : ComponentActivity() {
    private enum class Tool(val title: String, val label: String) {
        MERGE("Merge PDFs", "Merge"),
        SPLIT("Split PDF", "Split"),
        COMPRESS("Compress PDF", "Compress"),
        IMAGES("Images to PDF", "Images")
    }

    private var tool = Tool.MERGE
    private val queue = mutableListOf<PickedFile>()
    private val vault = mutableListOf<ProcessedFile>()
    private var latest: ProcessedFile? = null
    private var busy = false
    private var cameraOutput: Uri? = null
    private var cameraFile: File? = null
    private val toolButtons = mutableListOf<Button>()
    private lateinit var outputNameInput: EditText
    private lateinit var rangeInput: EditText
    private lateinit var splitMode: Spinner
    private lateinit var compressionPreset: Spinner
    private lateinit var pageSize: Spinner
    private lateinit var status: TextView
    private lateinit var queueSummary: TextView
    private lateinit var vaultSummary: LinearLayout
    private lateinit var runButton: Button
    private lateinit var processor: PdfProcessor

    private val filePicker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        uris.forEach { uri ->
            val name = displayName(uri)
            if (queue.none { it.uri == uri }) queue += PickedFile(name, uri)
        }
        refreshQueue()
    }

    private val cameraCapture = registerForActivityResult(ActivityResultContracts.TakePicture()) { captured ->
        val uri = cameraOutput
        if (captured && uri != null) {
            queue += PickedFile("camera_scan_${System.currentTimeMillis()}.jpg", uri, cameraFile)
            refreshQueue()
        } else {
            cameraFile?.delete()
        }
        cameraOutput = null
        cameraFile = null
    }

    private val saveOutput = registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { destination ->
        val item = latest
        if (destination == null || item == null) return@registerForActivityResult
        lifecycleScope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    contentResolver.openOutputStream(destination)?.use { output ->
                        item.file.inputStream().use { it.copyTo(output) }
                    } ?: throw IllegalStateException("Could not save the selected file.")
                }
            }.onSuccess {
                showStatus("Saved ${item.displayName}.")
            }.onFailure {
                showStatus(it.message ?: "Could not save the file.")
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.rgb(12, 14, 18)
        window.navigationBarColor = Color.rgb(12, 14, 18)
        processor = PdfProcessor(contentResolver, applicationContext, cacheDir)
        render()
    }

    private fun render() {
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(28))
            setBackgroundColor(Color.rgb(17, 19, 24))
        }
        val scroll = ScrollView(this).apply {
            addView(page)
            setFillViewport(true)
        }

        page.addView(text("PDF Shield", 28, Color.rgb(226, 226, 232), true))
        page.addView(text("Private, on-device PDF tools", 14, Color.rgb(187, 201, 207)))
        page.addView(space(20))

        val tools = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }
        toolButtons.clear()
        Tool.entries.forEach { selected ->
            val button = button(selected.label)
            button.isEnabled = !busy
            toolButtons += button
            button.setOnClickListener {
                tool = selected
                clearQueue()
                render()
            }
            tools.addView(button, LinearLayout.LayoutParams(0, dp(48), 1f).apply {
                marginEnd = dp(4)
            })
        }
        page.addView(tools)
        page.addView(space(16))
        page.addView(text(tool.title, 20, Color.rgb(165, 231, 255), true))
        page.addView(text("Files stay on this device. Nothing is uploaded.", 13, Color.LTGRAY))
        page.addView(space(12))

        val pickRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        pickRow.addView(button(if (tool == Tool.IMAGES) "Choose images" else "Choose PDFs").apply {
            setOnClickListener {
                filePicker.launch(arrayOf(if (tool == Tool.IMAGES) "image/*" else "application/pdf"))
            }
        }, weightedButton())
        if (tool == Tool.IMAGES) {
            pickRow.addView(button("Camera").apply { setOnClickListener { launchCamera() } }, weightedButton())
        }
        page.addView(pickRow)
        page.addView(space(8))
        queueSummary = text("", 14, Color.WHITE)
        page.addView(queueSummary)
        page.addView(button("Clear selected files").apply {
            setOnClickListener {
                clearQueue()
                refreshQueue()
            }
        })
        page.addView(space(12))

        page.addView(text("Output filename", 14, Color.LTGRAY, true))
        outputNameInput = editText("processed_document")
        page.addView(outputNameInput)

        when (tool) {
            Tool.SPLIT -> {
                page.addView(space(10))
                page.addView(text("Split mode", 14, Color.LTGRAY, true))
                splitMode = spinner(listOf("Extract page range", "One PDF per page (ZIP)"))
                page.addView(splitMode)
                page.addView(text("Page ranges, e.g. 1-3, 5", 14, Color.LTGRAY, true))
                rangeInput = editText("1-2")
                page.addView(rangeInput)
            }
            Tool.COMPRESS -> {
                page.addView(space(10))
                page.addView(text("Compression quality", 14, Color.LTGRAY, true))
                compressionPreset = spinner(listOf("Max shrink · 72 DPI", "Balanced · 100 DPI", "Clear · 135 DPI"))
                page.addView(compressionPreset)
            }
            Tool.IMAGES -> {
                page.addView(space(10))
                page.addView(text("Page size", 14, Color.LTGRAY, true))
                pageSize = spinner(listOf("A4", "US Letter", "Fit to image"))
                page.addView(pageSize)
            }
            Tool.MERGE -> Unit
        }

        page.addView(space(16))
        runButton = button("Run ${tool.title}").apply { setOnClickListener { runTool() } }
        page.addView(runButton, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(52)
        ))
        status = text("Ready when you are.", 14, Color.rgb(105, 246, 185))
        page.addView(status)
        val outputActions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        outputActions.addView(button("Save latest").apply {
            setOnClickListener { latest?.let { saveOutput.launch(it.displayName) } }
        }, weightedButton())
        outputActions.addView(button("Share latest").apply {
            setOnClickListener { latest?.let(::share) }
        }, weightedButton())
        page.addView(outputActions)

        page.addView(space(22))
        page.addView(text("Session vault", 20, Color.rgb(165, 231, 255), true))
        page.addView(text("Outputs remain in temporary app storage until cleared.", 13, Color.LTGRAY))
        page.addView(button("Clear session vault").apply {
            setOnClickListener {
                vault.forEach { it.file.delete() }
                vault.clear()
                latest = null
                renderVault()
                showStatus("Session vault cleared.")
            }
        })
        vaultSummary = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        page.addView(vaultSummary)
        setContentView(scroll)
        refreshQueue()
        renderVault()
    }

    private fun runTool() {
        if (busy) return
        val picked = queue.toList()
        val outputName = outputNameInput.text.toString()
        val selectedRange = if (tool == Tool.SPLIT) rangeInput.text.toString() else ""
        val splitEach = tool == Tool.SPLIT && splitMode.selectedItemPosition == 1
        val (dpi, quality) = when (if (tool == Tool.COMPRESS) compressionPreset.selectedItemPosition else 1) {
            0 -> 72 to 42
            2 -> 135 to 70
            else -> 100 to 58
        }
        val pageMode = when (if (tool == Tool.IMAGES) pageSize.selectedItemPosition else 0) {
            1 -> "LETTER"
            2 -> "FIT"
            else -> "A4"
        }
        val selectedTool = tool
        busy = true
        runButton.isEnabled = false
        toolButtons.forEach { it.isEnabled = false }
        showStatus("Processing locally…")
        lifecycleScope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    when (selectedTool) {
                        Tool.MERGE -> processor.merge(picked, outputName)
                        Tool.SPLIT -> {
                            require(picked.size == 1) { "Select exactly 1 PDF to split." }
                            processor.split(picked.single(), outputName, selectedRange, splitEach)
                        }
                        Tool.COMPRESS -> {
                            require(picked.size == 1) { "Select exactly 1 PDF to compress." }
                            processor.compress(picked.single(), outputName, dpi, quality)
                        }
                        Tool.IMAGES -> processor.imagesToPdf(picked, outputName, pageMode)
                    }
                }
            }.onSuccess { result ->
                latest = result
                vault.add(0, result)
                renderVault()
                showStatus("${result.summary} Ready to save or share.")
            }.onFailure { error ->
                showStatus(error.message ?: "Could not process the selected files.")
            }
            busy = false
            runButton.isEnabled = true
            toolButtons.forEach { it.isEnabled = true }
        }
    }

    private fun launchCamera() {
        val directory = File(cacheDir, "captures")
        if (!directory.exists() && !directory.mkdirs()) {
            showStatus("Could not create temporary camera storage.")
            return
        }
        val file = File(directory, "scan_${System.currentTimeMillis()}.jpg")
        cameraFile = file
        val outputUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        cameraOutput = outputUri
        runCatching { cameraCapture.launch(outputUri) }.onFailure {
            file.delete()
            cameraFile = null
            cameraOutput = null
            showStatus(it.message ?: "No camera app is available.")
        }
    }

    private fun share(item: ProcessedFile) {
        val contentUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", item.file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = item.mimeType
            putExtra(Intent.EXTRA_STREAM, contentUri)
            clipData = android.content.ClipData.newUri(contentResolver, item.displayName, contentUri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(Intent.createChooser(intent, "Share ${item.displayName}"))
    }

    private fun refreshQueue() {
        if (!::queueSummary.isInitialized) return
        queueSummary.text = if (queue.isEmpty()) {
            "No files selected."
        } else {
            queue.joinToString(separator = "\n") { "• ${it.name}" }
        }

        private fun clearQueue() {
            queue.forEach { it.temporaryFile?.delete() }
            queue.clear()
        }
    }

    private fun renderVault() {
        if (!::vaultSummary.isInitialized) return
        vaultSummary.removeAllViews()
        if (vault.isEmpty()) {
            vaultSummary.addView(text("No processed files yet.", 14, Color.LTGRAY))
            return
        }
        vault.forEach { item ->
            vaultSummary.addView(text("${item.displayName} · ${item.summary}", 13, Color.WHITE))
            vaultSummary.addView(button("Share ${item.displayName}").apply { setOnClickListener { share(item) } })
        }
    }

    private fun displayName(uri: Uri): String {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (column >= 0) return cursor.getString(column)
            }
        }
        return uri.lastPathSegment ?: "document"
    }

    private fun showStatus(message: String) {
        if (::status.isInitialized) status.text = message
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    private fun text(value: String, size: Int, color: Int, bold: Boolean = false) =
        TextView(this).apply {
            text = value
            textSize = size.toFloat()
            setTextColor(color)
            if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
            setPadding(0, dp(6), 0, dp(6))
        }

    private fun button(label: String) = Button(this).apply {
        text = label
        textSize = 13f
        setTextColor(Color.rgb(0, 53, 67))
        setBackgroundColor(Color.rgb(0, 210, 255))
        isAllCaps = false
        minHeight = dp(44)
    }

    private fun editText(value: String) = EditText(this).apply {
        setText(value)
        setTextColor(Color.WHITE)
        setHintTextColor(Color.LTGRAY)
        setPadding(dp(12), dp(8), dp(12), dp(8))
        setBackgroundColor(Color.rgb(40, 42, 46))
        textSize = 15f
    }

    private fun spinner(options: List<String>) = Spinner(this).apply {
        adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, options)
        setBackgroundColor(Color.rgb(40, 42, 46))
    }

    private fun space(height: Int) = View(this).apply {
        layoutParams = LinearLayout.LayoutParams(1, dp(height))
    }

    private fun weightedButton() = LinearLayout.LayoutParams(0, dp(48), 1f).apply {
        marginEnd = dp(6)
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
