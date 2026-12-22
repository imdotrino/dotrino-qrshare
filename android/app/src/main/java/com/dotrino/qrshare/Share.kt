package com.dotrino.qrshare

import com.dotrino.sdk.Crypto
import com.dotrino.sdk.Mailbox
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.util.UUID

/** Something to send. It is read by position: a file never sits whole in memory. */
interface Source {
    val name: String
    val mime: String
    val size: Long
    /** A text or a link: the other side shows it instead of saving it. */
    val isText: Boolean get() = false
    /** Exactly [length] bytes from [offset]; throws if they are not there. */
    fun read(offset: Long, length: Int): ByteArray
    fun close() {}
}

class TextSource(text: String, override val name: String) : Source {
    private val bytes = text.toByteArray(Charsets.UTF_8)
    override val mime = "text/plain"
    override val size = bytes.size.toLong()
    override val isText = size <= MAX_BYTES
    override fun read(offset: Long, length: Int): ByteArray = bytes.copyOfRange(offset.toInt(), offset.toInt() + length)

    /** `TEXT_MAX_BYTES` of the web: longer than this goes as any other file. */
    companion object { const val MAX_BYTES = 64 * 1024 }
}

/** What [Share] needs from the transport; [SessionRoad] is the real one. */
interface Road {
    val token: String?
    fun isDirect(token: String): Boolean
    fun goDirect(token: String)
    suspend fun send(token: String, payload: JsonObject, encPub: String, pubkey: String)
    fun close()
}

/**
 * THE TRANSFER, the sending half of `src/share.js`: whoever scans says hello with their keys, and
 * every file goes to each of them in pieces that are acknowledged one by one. Everything sealed end
 * to end by the library; which road it takes is the library's business too.
 *
 * The piece is 32 KB on the direct channel, so that it fits in one of its messages, and 512 KB
 * through the proxy. The piece size of a file does not change once it started.
 *
 * All the state is touched from one thread at a time ([scope]); the screen gets copies ([View]).
 */
class Share(private val publickey: String, private val encPub: String, private val road: Road, private val onChange: (View) -> Unit, private val log: (String, Throwable?) -> Unit) {
    enum class State { WAITING, SENDING, DONE, FAILED }
    data class Failure(val name: String, val code: String)
    data class PeerView(val sid: String, val n: Int, val total: Int, val done: Int, val busy: Boolean, val progress: Float, val failed: List<Failure>)
    data class View(val count: Int, val bytes: Long, val names: List<String>, val onlyText: Boolean, val peers: List<PeerView>) {
        val busy: Boolean get() = peers.any { it.busy }
    }

    private class Failed(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause)
    private class Picked(val id: String, val source: Source)
    private class Item(val picked: Picked) {
        var state = State.WAITING
        var code: String? = null
        var pieces: Pieces? = null
        val progress: Float get() = pieces?.let { it.got.toFloat() / it.of } ?: 0f
    }
    private class Peer(val sid: String, val n: Int, val publickey: String, val encPub: String, var token: String) {
        val out = mutableListOf<Item>()
        var pumping = false
        var wake: CompletableDeferred<Unit>? = null
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))
    private val picked = mutableListOf<Picked>()
    private val peers = LinkedHashMap<String, Peer>()

    fun pick(sources: List<Source>) = scope.launch {
        for (s in sources) picked.add(Picked(UUID.randomUUID().toString(), s))
        peers.values.forEach(::queue)
        changed()
    }

    fun retry(sid: String) = scope.launch {
        val p = peers[sid] ?: return@launch
        for (x in p.out) if (x.state == State.FAILED) { x.state = State.WAITING; x.code = null }
        pump(p); changed()
    }

    /** After reconnecting my token is another one: everybody has to know it. */
    fun online() = scope.launch { peers.values.forEach { welcome(it); it.wake?.complete(Unit) } }

    /** [senderEncPub]: the key that sealed it. It has to be the one of who it says it is. */
    fun receive(m: JsonObject, senderEncPub: String) = scope.launch {
        val sid = m.text("sid") ?: return@launch
        when (m.text("type")) {
            "hello" -> if (m.text("encPub") == senderEncPub) hello(sid, m)
            "got" -> {
                val p = peers[sid]?.takeIf { it.encPub == senderEncPub } ?: return@launch
                val item = p.out.find { it.picked.id == m.text("id") } ?: return@launch
                val i = (m["i"] as? JsonPrimitive)?.intOrNull ?: return@launch
                if (item.pieces?.ack(i) == true) { p.wake?.complete(Unit); changed() }
            }
        }
    }

    fun close() {
        scope.launch { withContext(Dispatchers.IO) { picked.forEach { it.source.close() } } }.invokeOnCompletion { scope.cancel() }
        road.close()
    }

    private fun hello(sid: String, m: JsonObject) {
        // This QR is only for receiving: whoever says they are sending scanned something else.
        if ((m["gives"] as? JsonPrimitive)?.booleanOrNull == true) return
        val pub = m.text("publickey") ?: return
        val enc = m.text("encPub") ?: return
        val token = m.text("token") ?: return
        val known = peers[sid]
        if (known != null && (known.publickey != pub || known.encPub != enc)) return
        val p = known ?: Peer(sid, peers.size + 1, pub, enc, token).also { peers[sid] = it }
        if (p.token != token) { p.token = token; p.wake?.complete(Unit) }
        welcome(p)
        road.goDirect(token)
        queue(p)
        changed()
    }

    private fun welcome(p: Peer) {
        val mine = road.token ?: return   // [online] says it as soon as there is one
        scope.launch {
            try { say(p, buildJsonObject { put("type", "welcome"); put("token", mine) }) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { log("could not answer device ${p.n}", e) }
        }
    }

    private suspend fun say(p: Peer, msg: JsonObject) =
        road.send(p.token, JsonObject(msg + ("sid" to JsonPrimitive(p.sid))), p.encPub, p.publickey)

    private fun queue(p: Peer) {
        for (x in picked) if (p.out.none { it.picked === x }) p.out.add(Item(x))
        pump(p)
    }

    private fun pump(p: Peer) {
        if (p.pumping) return
        p.pumping = true
        scope.launch {
            try {
                while (true) {
                    val item = p.out.find { it.state == State.WAITING } ?: break
                    item.state = State.SENDING; changed()
                    try { sendItem(p, item); item.state = State.DONE }
                    catch (e: CancellationException) { throw e }
                    catch (e: Exception) {
                        item.state = State.FAILED
                        item.code = (e as? Failed)?.code ?: "other"
                        log("could not send a file: ${item.code}", e)
                    }
                    changed()
                }
            } finally { p.pumping = false }
        }
    }

    private suspend fun sendItem(p: Peer, item: Item) {
        val src = item.picked.source
        val needsDirect = src.size > Mailbox.RELAY_MAX_BYTES
        if (needsDirect) direct(p)
        // A retry goes on where it was: the other side keeps its pieces, of the same size.
        val pieces = item.pieces ?: Pieces(src.size, if (road.isDirect(p.token)) DIRECT_PIECE else PROXY_PIECE).also { item.pieces = it }
        pieces.resend()
        val window = if (pieces.piece == DIRECT_PIECE) DIRECT_WINDOW else PROXY_WINDOW
        var stalls = 0
        while (!pieces.done) {
            if (needsDirect) direct(p)
            val token = p.token
            val before = pieces.got
            var lost = false
            val i = pieces.next(window)
            if (i != null) {
                val data = try { withContext(Dispatchers.IO) { src.read(pieces.offset(i), pieces.length(i)) } }
                    catch (e: java.io.IOException) { throw Failed("read", "could not read the file", e) }
                try { say(p, pieceMessage(item, pieces, i, data, p.out.size)); continue }
                catch (e: CancellationException) { throw e }
                // No connection right now: the wait below, and then it goes out again.
                catch (e: Exception) { lost = true; log("a piece did not go out", e) }
            }
            val wake = CompletableDeferred<Unit>()
            p.wake = wake
            withTimeoutOrNull(STALL_MS) { wake.await() }
            p.wake = null
            when {
                p.token != token -> { stalls = 0; pieces.resend() }
                pieces.got > before -> { stalls = 0; if (lost) pieces.resend() }
                ++stalls >= STALLS -> throw Failed("no-answer", "the other device stopped answering")
                else -> pieces.resend()
            }
        }
    }

    private fun pieceMessage(item: Item, pieces: Pieces, i: Int, data: ByteArray, count: Int) = buildJsonObject {
        val src = item.picked.source
        put("type", "piece"); put("id", item.picked.id); put("i", i); put("of", pieces.of); put("piece", pieces.piece)
        put("name", src.name); put("size", src.size); put("mime", src.mime); put("text", src.isText); put("count", count)
        put("data", Crypto.b64(data))
    }

    /** What does not fit through the proxy waits for the direct channel, and says so if there is none. */
    private suspend fun direct(p: Peer) {
        if (road.isDirect(p.token)) return
        road.goDirect(p.token)
        withTimeoutOrNull(DIRECT_WAIT_MS) { while (!road.isDirect(p.token)) delay(100) }
            ?: throw Failed("needs-direct", "too big without a direct channel")
    }

    private fun changed() = onChange(View(
        picked.size, picked.sumOf { it.source.size }, picked.take(3).map { it.source.name }, picked.size == 1 && picked[0].source.isText,
        peers.values.map { p ->
            PeerView(p.sid, p.n, p.out.size, p.out.count { it.state == State.DONE }, p.out.any { it.state == State.WAITING || it.state == State.SENDING },
                if (p.out.isEmpty()) 0f else p.out.sumOf { it.progress.toDouble() }.toFloat() / p.out.size,
                p.out.filter { it.state == State.FAILED }.map { Failure(it.picked.source.name, it.code ?: "other") })
        }))

    private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    companion object {
        const val DIRECT_PIECE = 32 * 1024
        const val PROXY_PIECE = 512 * 1024
        const val DIRECT_WINDOW = 128
        const val PROXY_WINDOW = 6
        const val STALL_MS = 12_000L
        const val STALLS = 5
        const val DIRECT_WAIT_MS = 15_000L
    }
}
