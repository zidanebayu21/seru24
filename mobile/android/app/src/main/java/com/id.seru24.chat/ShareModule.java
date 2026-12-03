package id.seru24.chat;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Menerima "Bagikan ke seru24" dari aplikasi lain (ACTION_SEND / ACTION_SEND_MULTIPLE, lihat AndroidManifest).
 * Isi yang dibagikan dibaca dari intent MainActivity, file-nya langsung disalin ke cache privat aplikasi (folder "shared")
 * supaya tetap bisa dibaca setelah izin sementara dari pengirim habis, lalu intent dikosongkan agar tidak diproses dua kali.
 * Berkas salinan dihapus JS (FileModule.deleteCached atau clearShared) setelah terkirim atau dibatalkan.
 * OWASP ASVS V12.1.1 (batas ukuran) dan V12.3.1 (nama file disaring, tidak bisa keluar dari folder tujuan).
 */
public class ShareModule extends ReactContextBaseJavaModule {
    private static final long MAX_FILE_BYTES = 50L * 1024 * 1024;
    private static final int MAX_FILES = 10;
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    ShareModule(ReactApplicationContext context) {
        super(context);
    }

    @Override
    public String getName() {
        return "Seru24Share";
    }

    /**
     * Isi bagikan yang menunggu: {text, files:[{uri,name,size,mime}]}, atau null bila tidak ada. File yang melebihi batas
     * atau gagal dibaca dilewati dan dihitung di "skipped".
     */
    @ReactMethod
    public void getPending(Promise promise) {
        Activity activity = getCurrentActivity();
        Intent intent = activity == null ? null : activity.getIntent();
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            promise.resolve(null);
            return;
        }
        final Intent shared = intent;
        activity.setIntent(new Intent(Intent.ACTION_MAIN)); // diproses sekali saja
        EXECUTOR.execute(() -> {
            try {
                WritableMap result = Arguments.createMap();
                CharSequence text = shared.getCharSequenceExtra(Intent.EXTRA_TEXT);
                if (text != null && text.length() > 0) result.putString("text", text.toString());

                WritableArray files = Arguments.createArray();
                int skipped = 0;
                for (Uri uri : streamUris(shared)) {
                    if (files.size() >= MAX_FILES) {
                        skipped++;
                        continue;
                    }
                    WritableMap copied = copyToCache(uri);
                    if (copied == null) skipped++;
                    else files.pushMap(copied);
                }
                result.putArray("files", files);
                result.putInt("skipped", skipped);
                promise.resolve(result);
            } catch (Exception e) {
                promise.reject("share_error", e.getMessage(), e);
            }
        });
    }

    /**
     * Semua URI file yang dibagikan: ClipData bila ada (diisi sistem untuk hampir semua aplikasi), selain itu EXTRA_STREAM
     * (aplikasi lama atau intent buatan tangan).
     */
    @SuppressWarnings("deprecation")
    private static List<Uri> streamUris(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri uri = clip.getItemAt(i).getUri();
                if (uri != null) uris.add(uri);
            }
        }
        if (!uris.isEmpty()) return uris;
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            List<Uri> list = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        } else {
            Uri single = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
                : (Uri) intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) uris.add(single);
        }
        return uris;
    }

    /** Hapus semua salinan sementara hasil "Bagikan" (dipanggil saat alur bagikan selesai atau dibatalkan). */
    @ReactMethod
    public void clearShared(Promise promise) {
        EXECUTOR.execute(() -> {
            File[] list = sharedDir().listFiles();
            if (list != null) for (File f : list) f.delete();
            promise.resolve(true);
        });
    }

    private File sharedDir() {
        File dir = new File(getReactApplicationContext().getCacheDir(), "shared");
        if (!dir.isDirectory()) dir.mkdirs();
        return dir;
    }

    /**
     * Hanya content:// dari aplikasi lain yang diterima. file:// dan provider milik seru24 sendiri ditolak: aplikasi
     * jahat bisa mengirim intent eksplisit yang menunjuk file privat seru24 (mis. lampiran hasil dekripsi di cache),
     * yang lalu ikut tersalin dan terkirim ke chat (OWASP MASVS-PLATFORM-1, ASVS 5.0 V5.3.2, CWE-22).
     */
    private boolean isForeignContent(Uri uri) {
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) return false;
        String authority = uri.getAuthority();
        String own = getReactApplicationContext().getPackageName();
        return authority != null && !authority.equals(own) && !authority.startsWith(own + ".");
    }

    /** Salin ke cache privat dengan batas ukuran; null bila terlalu besar, tidak bisa dibaca, atau sumbernya ditolak. */
    private WritableMap copyToCache(Uri uri) {
        if (!isForeignContent(uri)) return null;
        ContentResolver resolver = getReactApplicationContext().getContentResolver();
        String name = displayName(resolver, uri);
        File target = new File(sharedDir(), UUID.randomUUID().toString().substring(0, 8) + "-" + name);
        long total = 0;
        try (InputStream in = resolver.openInputStream(uri); FileOutputStream out = new FileOutputStream(target)) {
            if (in == null) return null;
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_FILE_BYTES) {
                    out.close();
                    target.delete();
                    return null;
                }
                out.write(buffer, 0, read);
            }
        } catch (Exception e) {
            android.util.Log.w("Seru24Share", "salin gagal: " + uri, e);
            target.delete();
            return null;
        }
        if (total == 0) {
            target.delete();
            return null;
        }
        String mime = resolver.getType(uri);
        if (mime == null) {
            String ext = MimeTypeMap.getFileExtensionFromUrl(name);
            mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
        }
        WritableMap map = Arguments.createMap();
        map.putString("uri", Uri.fromFile(target).toString());
        map.putString("name", name);
        map.putDouble("size", total);
        map.putString("mime", mime == null ? "application/octet-stream" : mime);
        return map;
    }

    /** Nama tampilan tanpa pemisah path dan karakter kontrol; "dokumen" bila tidak ada. */
    private static String displayName(ContentResolver resolver, Uri uri) {
        String name = null;
        try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0 && !cursor.isNull(index)) name = cursor.getString(index);
            }
        } catch (Exception ignored) {
            // pakai nama cadangan
        }
        if (name == null || name.isEmpty()) name = uri.getLastPathSegment();
        if (name == null) name = "dokumen";
        name = name.replaceAll("[\\\\/\\p{Cntrl}]", "_").trim();
        if (name.isEmpty()) name = "dokumen";
        return name.length() > 100 ? name.substring(name.length() - 100) : name;
    }
}
