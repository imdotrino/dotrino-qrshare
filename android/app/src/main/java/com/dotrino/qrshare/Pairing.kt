package com.dotrino.qrshare

import com.dotrino.sdk.Crypto
import com.dotrino.sdk.DeviceKeys
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import javax.crypto.KeyAgreement

/**
 * THE QR CODE: the same one the web makes (`src/pairing.js`). It opens the PWA, so whoever scans it
 * receives in the browser with nothing installed. The keys go in the `#fragment`, which never
 * reaches the server. The number changes when the two sides change what they say to each other.
 */
object Pairing {
    const val SITE = "https://qrshare.dotrino.com/"
    private const val GET = "2"

    fun url(publickey: String, encPub: String): String = SITE + "#" + (listOf(GET) + coords(publickey) + coords(encPub)).joinToString(".")

    private fun coords(jwk: String): List<String> {
        val o = Json.parseToJsonElement(jwk).jsonObject
        return listOf("x", "y").map { o.getValue(it).jsonPrimitive.content }
    }
}

/**
 * Keys of ONE transfer, in memory: it pairs by QR and is over. Keeping them would make every
 * transfer the same recognizable identity for the proxy, so the phone's profile is not used.
 */
class EphemeralKeys : DeviceKeys {
    private val signing: PrivateKey
    private val sealing: PrivateKey
    override val publickey: String
    override val encPub: String

    init {
        val gen = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }
        val s = gen.generateKeyPair(); val e = gen.generateKeyPair()
        signing = s.private; sealing = e.private
        publickey = Crypto.jwkOf(s.public as ECPublicKey); encPub = Crypto.jwkOf(e.public as ECPublicKey)
    }

    override suspend fun sign(text: String): String = Signature.getInstance("SHA256withECDSA").run {
        initSign(signing); update(text.toByteArray(Charsets.UTF_8)); Crypto.b64(Crypto.derToP1363(sign()))
    }

    override suspend fun agree(peer: PublicKey): ByteArray = KeyAgreement.getInstance("ECDH").run { init(sealing); doPhase(peer, true); generateSecret() }
}
