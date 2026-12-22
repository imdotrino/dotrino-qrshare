package com.dotrino.qrshare

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.dotrino.sdk.Profile
import com.dotrino.sdk.webrtc.WebRtcDirect

/**
 * ONE TRANSFER: its keys, its connection and its QR. Each share is a new one, so whoever scanned the
 * previous QR does not get what is shared next. It lives outside the activity, which the system
 * recreates when the language changes.
 */
class Transfer private constructor(context: Context) {
    private val ui = Handler(Looper.getMainLooper())
    private val log = { what: String, e: Throwable? -> Log.w(Intake.TAG, what, e); Unit }
    private val road: SessionRoad
    private val share: Share
    val url: String

    /** On the UI thread, after every change. */
    var onChange: (() -> Unit)? = null
    var view = Share.View(0, 0, emptyList(), false, emptyList()); private set
    var online = false; private set
    /** The first connection is still being made: that is not «no connection». */
    var everOnline = false; private set
    var unread = 0; private set
    var preparing = false
        set(v) { field = v; onChange?.invoke() }

    init {
        val keys = EphemeralKeys()
        url = Pairing.url(keys.publickey, keys.encPub)
        road = SessionRoad(Profile.of(keys), WebRtcDirect(context.applicationContext).also { it.onWarn = log }, log)
        share = Share(keys.publickey, keys.encPub, road, { v -> post { view = v } }, log)
        road.start(
            onState = { on -> post { online = on; if (on) everOnline = true } },
            onOnline = { share.online() },
            onMessage = { m, sender -> share.receive(m, sender) },
        )
    }

    private fun post(change: () -> Unit) { ui.post { change(); onChange?.invoke() } }

    fun add(shared: Intake.Shared) {
        unread += shared.unread
        // After the files are in the view, so the screen never says «nothing» in between.
        share.pick(shared.sources).invokeOnCompletion { post { preparing = false } }
    }

    fun retry(sid: String) { share.retry(sid) }
    private fun close() { onChange = null; share.close() }

    companion object {
        var current: Transfer? = null; private set
        fun start(context: Context): Transfer { stop(); return Transfer(context).also { current = it } }
        fun stop() { current?.close(); current = null }
    }
}
