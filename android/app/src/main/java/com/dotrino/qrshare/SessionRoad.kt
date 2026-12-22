package com.dotrino.qrshare

import com.dotrino.sdk.DirectTransport
import com.dotrino.sdk.Profile
import com.dotrino.sdk.SealedSession
import kotlinx.serialization.json.JsonObject

/** The real transport: a [SealedSession] with the keys of this transfer and, on a phone, WebRTC. */
class SessionRoad(profile: Profile, private val webrtc: DirectTransport?, log: (String, Throwable?) -> Unit) : Road {
    private val session = SealedSession(PROXIES, profile, APP).also { s -> s.onWarn = log; webrtc?.let(s::useDirect) }

    /** Connects. [onState] says whether there is a connection. */
    fun start(onState: (Boolean) -> Unit, onOnline: () -> Unit, onMessage: (JsonObject, String) -> Unit) {
        session.onMessage { onMessage(it.payload, it.senderEncPub) }
        session.onStatus { onState(it.state == "online") }
        session.onOnline(onOnline)
        session.start()
    }

    override val token: String? get() = session.token
    override fun isDirect(token: String): Boolean = webrtc?.isOpen(token) == true
    override fun goDirect(token: String) {
        val rtc = webrtc ?: return
        // A negotiation that failed is not tried again by itself.
        if (rtc.route(token) == "failed") rtc.close(token)
        rtc.upgrade(token)
    }
    override suspend fun send(token: String, payload: JsonObject, encPub: String, pubkey: String) = session.sendSealedTo(token, payload, listOf(encPub), pubkey)
    override fun close() = session.close()

    companion object {
        /** The same name the PWA uses: both ends are the same app. */
        const val APP = "qrshare"
        val PROXIES = listOf("wss://proxy.dotrino.com", "wss://proxy2.dotrino.com")
    }
}
