package com.dotrino.qrshare

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import com.dotrino.sdk.ui.DotrinoLocale
import com.dotrino.sdk.ui.DotrinoQr
import com.dotrino.sdk.ui.DotrinoTopbar
import kotlin.concurrent.thread

/**
 * THE SCREEN. What another app shares opens straight on the QR; opened from the launcher, it lets
 * the person choose the files. Receiving is the web's: whoever scans needs nothing installed.
 */
class MainActivity : Activity() {
    private lateinit var content: LinearLayout
    private lateinit var qr: ImageView
    private var qrUrl: String? = null
    private var drawing = false

    override fun attachBaseContext(base: Context) = super.attachBaseContext(DotrinoLocale.wrap(base))

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        I18n.load(this)
        // The screen going off cuts the transfer halfway.
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        qr = ImageView(this).apply { background = rounded(getColor(R.color.n_card), px(12)); contentDescription = t("scan"); tag = "qr" }
        setContentView(frame())
        // Recreated (language): the transfer goes on, and its files are not read twice.
        if (saved == null && Intake.isShare(intent)) receive(intent)
        else Transfer.current?.onChange = ::render
        render()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (!Intake.isShare(intent)) return
        val now = Transfer.current
        if (now == null || !(now.preparing || now.view.busy)) return receive(intent)
        AlertDialog.Builder(this).setTitle(t("busyTitle"))
            .setPositiveButton(t("busyAdd")) { _, _ -> receive(intent, now) }
            .setNegativeButton(t("busyNew")) { _, _ -> receive(intent) }
            .show()
    }

    override fun onDestroy() {
        if (isFinishing) Transfer.stop() else Transfer.current?.onChange = null
        super.onDestroy()
    }

    private fun receive(intent: Intent, into: Transfer? = null) = load(into) { Intake.read(applicationContext, intent, t("textFile") + ".txt") }

    /** The QR shows right away; the files join when they are open. */
    private fun load(into: Transfer?, read: () -> Intake.Shared) {
        val transfer = into ?: Transfer.start(this)
        transfer.onChange = ::render
        transfer.preparing = true
        thread(name = "qrshare-intake") {
            // The intent is another app's: what is in it may not even be readable. The screen says so.
            val shared = try { read() } catch (e: RuntimeException) { Log.e(Intake.TAG, "could not read what was shared", e); Intake.Shared(emptyList(), 1) }
            runOnUiThread { transfer.add(shared) }
        }
    }

    // ---------- choosing here ----------

    private fun choose(type: String, vararg types: String) {
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        if (types.isNotEmpty()) pick.putExtra(Intent.EXTRA_MIME_TYPES, types)
        try { startActivityForResult(pick, PICK) } catch (e: ActivityNotFoundException) { Log.e(Intake.TAG, "this phone has no file picker", e) }
    }

    @Deprecated("The replacement needs AndroidX")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request, result, data)
        if (request != PICK || result != RESULT_OK || data == null) return
        val clip = data.clipData
        val uris: List<Uri> = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data.data)
        if (uris.isNotEmpty()) load(Transfer.current) { Intake.open(applicationContext, uris) }
    }

    private fun pickers(first: String) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        add(pill(first, filled = Transfer.current == null) { choose("*/*", "image/*", "video/*") }.apply { tag = "pick-photos" })
        add(pill(t("files")) { choose("*/*") }.apply { tag = "pick-files" }, top = 8)
    }

    // ---------- drawing ----------

    private fun frame() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundColor(getColor(R.color.n_bg))
        addView(DotrinoTopbar(this@MainActivity, repo = "imdotrino/dotrino-qrshare", brand = DotrinoTopbar.Brand(getString(R.string.app_name), R.drawable.qrshare_brand)) {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(DotrinoTopbar.HOME)))
        }.view)
        content = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; setPadding(px(16), px(16), px(16), px(24)) }
        addView(ScrollView(context).apply { addView(content) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsets.CONSUMED
        }
    }

    /** Once per frame, however many pieces are acknowledged. */
    private fun render() {
        if (drawing) return
        drawing = true
        content.post { drawing = false; if (!isDestroyed) draw() }
    }

    private fun draw() {
        content.removeAllViews()
        val transfer = Transfer.current
        content.add(if (transfer == null) home() else sending(transfer))
        if (transfer != null) content.add(pill(t("startOver")) { Transfer.stop(); render() }.apply { tag = "start-over" }, top = 16, width = ViewGroup.LayoutParams.WRAP_CONTENT)
    }

    private fun home() = card().apply {
        add(label(t("send"), 20f, bold = true))
        add(label(t("subtitle"), 15f, R.color.n_muted), top = 6)
        add(label(t("sendHint"), 15f, R.color.n_muted), top = 6)
        add(pickers(t("photos")), top = 16)
    }

    private fun sending(transfer: Transfer) = card().apply {
        val v = transfer.view
        val empty = !transfer.preparing && v.count == 0
        add(label(when {
            transfer.preparing -> t("preparing")
            v.onlyText -> t("pickedText")
            v.count == 1 -> t("pickedOne", "size" to sizeText(v.bytes))
            v.count == 0 -> t("nothing")
            else -> t("pickedMany", "n" to v.count, "size" to sizeText(v.bytes))
        }, 16f, bold = true, center = true).apply { tag = "picked" })
        if (!v.onlyText && v.count > 0) add(label(v.names.joinToString("\n") + if (v.count > v.names.size) "\n…" else "", 13f, R.color.n_muted, center = true), top = 4)
        if (transfer.unread > 0) {
            add(label(if (transfer.unread == 1) t("unreadOne") else t("unreadMany", "n" to transfer.unread), 14f, R.color.n_danger, center = true).apply { tag = "unread" }, top = 8)
        }
        if (!empty) {
            val side = minOf(px(320), resources.displayMetrics.widthPixels - px(64), resources.displayMetrics.heightPixels - px(120))
            (qr.parent as? ViewGroup)?.removeView(qr)
            if (qrUrl != transfer.url) { qr.setImageBitmap(DotrinoQr.bitmap(transfer.url, side)); qrUrl = transfer.url }
            add(label(t("scan"), 16f, bold = true, center = true), top = 14)
            add(qr, top = 8, width = side, height = side)
            if (!transfer.online) add(label(t(if (transfer.everOnline) "offline" else "connecting"), 14f, R.color.n_muted, center = true).apply { tag = "connection" }, top = 8)
            add(label(t("scanHint"), 14f, R.color.n_muted, center = true), top = 8)
            add(pill(t("link")) { sendLink(transfer.url) }.apply { tag = "link" }, top = 12)
            for (p in v.peers) add(peer(transfer, p), top = 14)
        }
        add(pickers(t(if (empty) "photos" else "more")), top = 16)
    }

    private fun peer(transfer: Transfer, p: Share.PeerView) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        tag = "peer-${p.n}"
        val (text, color) = when {
            p.busy -> t("sendingTo", "done" to p.done, "total" to p.total) to R.color.n_muted
            p.failed.isNotEmpty() -> t("sentFail", "n" to p.failed.size) to R.color.n_danger
            else -> t("sentAll") to R.color.n_green
        }
        add(label("${t("device", "n" to p.n)}: $text", 15f, color, bold = true))
        if (p.busy) add(ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000; progress = (p.progress * 1000).toInt()
            progressTintList = ColorStateList.valueOf(getColor(R.color.n_accent))
        }, top = 4)
        for (f in p.failed.take(3)) add(label("${f.name}: ${I18n.error(f.code)}", 13f, R.color.n_muted), top = 4)
        if (!p.busy && p.failed.isNotEmpty()) add(pill(t("retry")) { transfer.retry(p.sid) }, top = 8)
    }

    /** The same link the QR carries, through whatever app the person chooses (not this one). */
    private fun sendLink(url: String) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url)
        startActivity(Intent.createChooser(send, t("link")).putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(this, MainActivity::class.java))))
    }

    private companion object { const val PICK = 1 }
}
