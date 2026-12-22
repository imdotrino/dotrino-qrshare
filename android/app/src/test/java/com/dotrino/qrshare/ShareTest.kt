package com.dotrino.qrshare

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

class ShareTest {
    // ---------- the QR ----------

    @Test fun `the QR opens the site and carries both keys`() {
        val k = EphemeralKeys()
        val url = Pairing.url(k.publickey, k.encPub)
        // The same check as `decodePairing` in src/pairing.js.
        assertTrue(url, Regex("https://qrshare\\.dotrino\\.com/#2(\\.[A-Za-z0-9_-]{43}){4}").matches(url))
        val c = url.substringAfter('#').split('.')
        assertEquals("""{"kty":"EC","crv":"P-256","x":"${c[1]}","y":"${c[2]}"}""", k.publickey)
        assertEquals("""{"kty":"EC","crv":"P-256","x":"${c[3]}","y":"${c[4]}"}""", k.encPub)
    }

    // ---------- the shared text ----------

    @Test fun `the title goes with a link and not with files`() {
        assertEquals("Un artículo\nhttps://example.com", Intake.sharedText("Un artículo", "https://example.com", false))
        assertEquals("https://example.com", Intake.sharedText("Un artículo", "https://example.com", true))
        assertEquals("Un artículo https://example.com", Intake.sharedText("Un artículo", "Un artículo https://example.com", false))
        assertEquals("", Intake.sharedText("", "", false))
    }

    // ---------- the pieces ----------

    @Test fun `pieces cover the file exactly`() {
        assertEquals(1, Pieces(0, 1024).of); assertEquals(0, Pieces(0, 1024).length(0))
        assertEquals(1, Pieces(1024, 1024).of)
        val p = Pieces(2500, 1024)
        assertEquals(listOf(1024, 1024, 452), (0 until p.of).map(p::length))
        assertEquals(5L * 1024 * 1024 * 1024 - 32 * 1024, Pieces(5L * 1024 * 1024 * 1024, 32 * 1024).let { it.offset(it.of - 1) })
    }

    @Test fun `the window waits for acknowledgements and what is lost goes again`() {
        val p = Pieces(5 * 1024, 1024)
        assertEquals(listOf(0, 1), listOf(p.next(2), p.next(2))); assertNull(p.next(2))
        assertTrue(p.ack(1)); assertFalse(p.ack(1)); assertFalse(p.ack(9)); assertFalse(p.ack(-1))
        assertEquals(2, p.next(2)); assertNull(p.next(2))
        p.resend()
        assertEquals(listOf(0, 2), listOf(p.next(2), p.next(2)))
        listOf(0, 2, 3, 4).forEach(p::ack)
        assertTrue(p.done); assertNull(p.next(2))
    }

    // ---------- the transfer, against a receiver that follows src/share.js ----------

    private class Bytes(override val name: String, private val bytes: ByteArray, private val broken: Boolean = false) : Source {
        override val mime = "application/octet-stream"
        override val size = bytes.size.toLong()
        override fun read(offset: Long, length: Int) = if (broken) throw IOException("gone") else bytes.copyOfRange(offset.toInt(), offset.toInt() + length)
    }

    /** A file of [size] that is not there: only for what must fail before reading. */
    private class Huge(override val size: Long) : Source {
        override val name = "movie.mkv"; override val mime = "video/x-matroska"
        override fun read(offset: Long, length: Int): ByteArray = error("must not be read")
    }

    private inner class World(private val direct: Boolean, private val drop: (Int) -> Boolean = { false }) : Road {
        val host = EphemeralKeys()
        val views = java.util.concurrent.CopyOnWriteArrayList<Share.View>()
        val phones = ConcurrentHashMap<String, Phone>()
        val share = Share(host.publickey, host.encPub, this, { views.add(it) }, { _, _ -> })
        private val sends = java.util.concurrent.atomic.AtomicInteger()
        override val token = "host-token"
        override fun isDirect(token: String) = direct
        override fun goDirect(token: String) {}
        override fun close() {}
        override suspend fun send(token: String, payload: JsonObject, encPub: String, pubkey: String) {
            val phone = phones.getValue(token)
            assertEquals(phone.keys.encPub, encPub); assertEquals(phone.keys.publickey, pubkey)
            if (payload["type"]!!.jsonPrimitive.content == "piece" && drop(sends.getAndIncrement())) throw IOException("no connection")
            phone.receive(payload)
        }
        suspend fun until(what: (Share.View) -> Boolean) = withTimeout(20_000) { while (views.lastOrNull()?.let(what) != true) delay(5) }
    }

    private class Phone(val world: World, val token: String, val sid: String = "sid-$token") {
        val keys = EphemeralKeys()
        val welcomed = CompletableDeferred<String>()
        val files = ConcurrentHashMap<String, Array<ByteArray?>>()
        val pieceSizes = ConcurrentHashMap.newKeySet<Int>()
        var texts = ConcurrentHashMap.newKeySet<String>()
        init { world.phones[token] = this }
        fun hello(gives: Boolean = false, sealedBy: String = keys.encPub) = world.share.receive(buildJsonObject {
            put("type", "hello"); put("sid", sid); put("publickey", keys.publickey); put("encPub", keys.encPub); put("token", token); put("gives", gives)
        }, sealedBy)
        fun receive(m: JsonObject) {
            assertEquals(sid, m["sid"]!!.jsonPrimitive.content)
            if (m["type"]!!.jsonPrimitive.content == "welcome") { welcomed.complete(m["token"]!!.jsonPrimitive.content); return }
            // The conditions of `onPiece`: the web drops whatever does not meet them.
            val i = m["i"]!!.jsonPrimitive.int; val of = m["of"]!!.jsonPrimitive.int
            val piece = m["piece"]!!.jsonPrimitive.int; val size = m["size"]!!.jsonPrimitive.long
            assertTrue(piece in 1024..512 * 1024)
            assertEquals(maxOf(1L, (size + piece - 1) / piece), of.toLong())
            val data = Base64.getDecoder().decode(m["data"]!!.jsonPrimitive.content)
            assertEquals(minOf(piece.toLong(), size - i.toLong() * piece), data.size.toLong())
            val name = m["name"]!!.jsonPrimitive.content
            files.getOrPut(name) { arrayOfNulls(of) }[i] = data
            pieceSizes.add(piece)
            if (m["text"]!!.jsonPrimitive.booleanOrNull == true) texts.add(name)
            world.share.receive(buildJsonObject { put("type", "got"); put("sid", sid); put("id", m["id"]!!); put("i", i) }, keys.encPub)
        }
        fun whole(name: String): ByteArray = files.getValue(name).fold(ByteArray(0)) { a, b -> a + b!! }
    }

    private fun random(n: Int) = ByteArray(n).also { java.util.Random(n.toLong()).nextBytes(it) }
    private fun test(block: suspend () -> Unit) = runBlocking(Dispatchers.Default) { block() }

    @Test fun `everything reaches two phones, whenever they scan`() = test {
        val w = World(direct = true)
        val a = random(300_000); val b = random(1)
        val early = Phone(w, "a").also { it.hello() }
        assertEquals("host-token", withTimeout(5000) { early.welcomed.await() })
        w.share.pick(listOf(Bytes("a.bin", a), Bytes("b.bin", b), Bytes("empty.bin", ByteArray(0)), TextSource("hola", "Texto.txt")))
        val late = Phone(w, "b").also { it.hello(); it.hello() }
        w.until { v -> v.peers.size == 2 && v.peers.all { !it.busy && it.done == 4 } }
        for (p in listOf(early, late)) {
            assertArrayEquals(a, p.whole("a.bin")); assertArrayEquals(b, p.whole("b.bin")); assertEquals(0, p.whole("empty.bin").size)
            assertEquals(setOf("Texto.txt"), p.texts); assertEquals("hola", String(p.whole("Texto.txt")))
            assertEquals(setOf(Share.DIRECT_PIECE), p.pieceSizes)
        }
    }

    @Test fun `through the proxy the pieces are bigger`() = test {
        val w = World(direct = false)
        val a = random(1_300_000)
        w.share.pick(listOf(Bytes("a.bin", a)))
        val p = Phone(w, "a").also { it.hello() }
        w.until { v -> v.peers.any { it.done == 1 } }
        assertArrayEquals(a, p.whole("a.bin")); assertEquals(setOf(Share.PROXY_PIECE), p.pieceSizes)
    }

    @Test fun `a piece that did not go out is sent again after reconnecting`() = test {
        val w = World(direct = true, drop = { it == 1 })
        val a = random(200_000)
        w.share.pick(listOf(Bytes("a.bin", a)))
        val p = Phone(w, "a").also { it.hello() }
        withTimeout(20_000) { while (w.views.lastOrNull()?.peers?.any { it.done == 1 } != true) { w.share.online(); delay(20) } }
        assertArrayEquals(a, p.whole("a.bin"))
    }

    @Test fun `a file that cannot be read fails alone and says why`() = test {
        val w = World(direct = true)
        w.share.pick(listOf(Bytes("gone.bin", random(10), broken = true), Bytes("ok.bin", random(10))))
        Phone(w, "a").hello()
        w.until { v -> v.peers.any { !it.busy && it.done == 1 } }
        assertEquals(listOf(Share.Failure("gone.bin", "read")), w.views.last().peers[0].failed)
    }

    @Test fun `too big without a direct channel is said and not read`() = test {
        val w = World(direct = false)
        w.share.pick(listOf(Huge(3L * 1024 * 1024 * 1024)))
        Phone(w, "a").hello()
        w.until { v -> v.peers.any { it.failed.isNotEmpty() } }
        assertEquals("needs-direct", w.views.last().peers[0].failed[0].code)
    }

    @Test fun `nobody gets in with a key that is not theirs`() = test {
        val w = World(direct = true)
        w.share.pick(listOf(Bytes("a.bin", random(10))))
        Phone(w, "forged").hello(sealedBy = EphemeralKeys().encPub).join()
        Phone(w, "gives").hello(gives = true).join()
        val real = Phone(w, "real"); real.hello().join()
        // Taking over a known `sid` with other keys.
        Phone(w, "thief", sid = real.sid).hello().join()
        w.until { v -> v.peers.any { it.done == 1 } }
        assertEquals(1, w.views.last().peers.size)
        assertTrue(w.phones.getValue("thief").files.isEmpty())
    }
}
