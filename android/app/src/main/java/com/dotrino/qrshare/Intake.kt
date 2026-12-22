package com.dotrino.qrshare

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileDescriptor
import java.io.IOException

/**
 * WHAT COMES FROM «SHARE» (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`): one or many files of any kind,
 * a text or a link. A file stays where it is: its descriptor is kept open and it is read by position.
 * Only one that cannot be read that way (a stream) is copied, to the cache on disk.
 */
object Intake {
    /** [unread]: how many of the shared files could not be opened. */
    class Shared(val sources: List<Source>, val unread: Int)

    fun isShare(intent: Intent?): Boolean = intent != null &&
        (intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE) &&
        // Opened again from the recent apps, the system hands the old intent over: it is not a new share.
        intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0

    /** Reads the disk: not on the UI thread. */
    fun read(context: Context, intent: Intent, textName: String): Shared {
        val files = open(context, uris(intent))
        val title = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT) ?: intent.getCharSequenceExtra(Intent.EXTRA_TITLE)
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT) ?: intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)?.joinToString("\n")
        val words = sharedText(title?.toString().orEmpty(), text?.toString().orEmpty(), withFiles = files.sources.isNotEmpty() || files.unread > 0)
        return Shared(if (words.isEmpty()) files.sources else files.sources + TextSource(words, textName), files.unread)
    }

    fun open(context: Context, uris: List<Uri>): Shared {
        val sources = uris.mapNotNull { uri ->
            try { FileSource.open(context, uri) } catch (e: Exception) {
                // A provider can throw anything: that file is counted as not read, and the screen says so.
                android.util.Log.w(TAG, "could not open a shared file", e); null
            }
        }
        return Shared(sources, uris.size - sources.size)
    }

    /** Same rule as `sharedText` in `src/inbox.js`: with files the title is usually the app's name. */
    fun sharedText(title: String, text: String, withFiles: Boolean): String =
        listOfNotNull(title.takeIf { it.isNotEmpty() && !withFiles && it !in text }, text.takeIf { it.isNotEmpty() }).joinToString("\n")

    private fun uris(intent: Intent): List<Uri> {
        val extra = if (intent.action == Intent.ACTION_SEND_MULTIPLE) streams(intent) else listOfNotNull(stream(intent))
        val clip = intent.clipData
        return extra.ifEmpty { if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } }.distinct()
    }

    @Suppress("DEPRECATION")
    private fun stream(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)

    @Suppress("DEPRECATION")
    private fun streams(intent: Intent): List<Uri> =
        (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)).orEmpty().filterNotNull()

    const val TAG = "qrshare"
}

/** A file of another app, open and read by position (several devices can be at different points). */
class FileSource private constructor(override val name: String, override val mime: String, override val size: Long, private val file: ParcelFileDescriptor) : Source {
    override fun read(offset: Long, length: Int): ByteArray {
        val bytes = ByteArray(length)
        var at = 0
        while (at < length) {
            val n = try { Os.pread(file.fileDescriptor, bytes, at, length - at, offset + at) } catch (e: ErrnoException) { throw IOException(e) }
            if (n <= 0) throw IOException("the file ended at ${offset + at}, before its size ($size)")
            at += n
        }
        return bytes
    }

    override fun close() { try { file.close() } catch (e: IOException) { android.util.Log.w(Intake.TAG, "could not close a file", e) } }

    companion object {
        fun open(context: Context, uri: Uri): FileSource {
            // `file://` could point at this app's own files: only what another app hands over.
            if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw IOException("only content: URIs are accepted, not ${uri.scheme}:")
            val resolver = context.contentResolver
            val mime = resolver.getType(uri)?.takeIf { '*' !in it } ?: "application/octet-stream"
            val name = nameOf(resolver, uri, mime)
            val given = resolver.openFileDescriptor(uri, "r") ?: throw IOException("the provider gave no file")
            val size = seekableSize(given.fileDescriptor)
            if (size != null) return FileSource(name, mime, size, given)
            val copy = spool(context, given)
            return FileSource(name, mime, copy.statSize, copy)
        }

        /** The real size, or null if it cannot be read by position (a pipe). */
        private fun seekableSize(fd: FileDescriptor): Long? = try {
            if (OsConstants.S_ISREG(Os.fstat(fd).st_mode)) Os.fstat(fd).st_size else null
        } catch (e: ErrnoException) { throw IOException(e) }

        /** Copies the stream to the cache. The copy has no name on disk: closing it (or dying) frees it. */
        private fun spool(context: Context, from: ParcelFileDescriptor): ParcelFileDescriptor {
            val tmp = File.createTempFile("share", null, context.cacheDir)
            try {
                ParcelFileDescriptor.AutoCloseInputStream(from).use { input -> tmp.outputStream().use { input.copyTo(it, 256 * 1024) } }
                return ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY)
            } finally { tmp.delete() }
        }

        private fun nameOf(resolver: ContentResolver, uri: Uri, mime: String): String {
            val told = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
            val name = told?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "file"
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
            return if ('.' in name || ext == null) name else "$name.$ext"
        }
    }
}
