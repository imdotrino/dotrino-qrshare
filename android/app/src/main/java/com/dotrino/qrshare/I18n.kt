package com.dotrino.qrshare

import android.content.Context
import com.dotrino.sdk.Mailbox
import com.dotrino.sdk.ui.DotrinoLocale
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.Locale

/** The app's texts, out of the PWA's (`scripts/native-i18n.mjs` → assets/i18n.json). A missing key or variable is an error. */
object I18n {
    private var dict: Map<String, Map<String, String>>? = null
    var lang = "es"; private set

    fun load(context: Context) {
        if (dict == null) dict = parse(context.assets.open("i18n.json").use { it.readBytes().toString(Charsets.UTF_8) })
        lang = DotrinoLocale.current(context)
    }

    fun parse(text: String): Map<String, Map<String, String>> =
        Json.parseToJsonElement(text).jsonObject.mapValues { (_, v) -> v.jsonObject.mapValues { it.value.jsonPrimitive.content } }

    fun t(key: String, vararg vars: Pair<String, Any>): String {
        val s = dict?.get(lang)?.get(key) ?: throw IllegalStateException("missing i18n key: $key ($lang)")
        val m = vars.toMap()
        return Regex("\\{(\\w+)\\}").replace(s) { (m[it.groupValues[1]] ?: throw IllegalStateException("missing i18n var in $key")).toString() }
    }

    /** `errorText` of the PWA. */
    fun error(code: String): String = when (code) {
        "needs-direct" -> t("err_needs-direct", "mb" to Mailbox.RELAY_MAX_BYTES / (1024 * 1024))
        "no-answer", "read" -> t("err_$code")
        else -> t("err_other")
    }
}

fun t(key: String, vararg vars: Pair<String, Any>) = I18n.t(key, *vars)

/** `sizeText` of the PWA. */
fun sizeText(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "%.0f KB".format(Locale.US, bytes / 1024.0)
    bytes < 1024L * 1024 * 1024 -> "%.1f MB".format(Locale.US, bytes / 1024.0 / 1024)
    else -> "%.2f GB".format(Locale.US, bytes / 1024.0 / 1024 / 1024)
}
