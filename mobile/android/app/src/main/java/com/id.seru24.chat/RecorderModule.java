package id.seru24.chat;

import android.media.MediaRecorder;
import android.os.Build;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.io.File;

/**
 * Perekam pesan suara memakai MediaRecorder bawaan Android (AAC dalam MP4, mono, 32 kbps: ukuran kecil untuk suara).
 * Hasil rekaman ditulis ke cache privat aplikasi (folder "voice"), lalu dienkripsi dan diunggah lewat jalur dokumen yang
 * sama dengan file biasa; berkas sementara dihapus JS lewat FileModule.deleteCached begitu terkirim atau dibatalkan.
 * Izin mikrofon diminta JS (PermissionsAndroid) sebelum start(). Hanya satu rekaman pada satu waktu.
 */
public class RecorderModule extends ReactContextBaseJavaModule {
    private static final String LIMIT_EVENT = "seru24RecorderLimit";
    private static final int MAX_DURATION_MS = 300_000;
    private static final long MIN_DURATION_MS = 1_000;

    private MediaRecorder recorder;
    private File file;
    private long startedAt;

    RecorderModule(ReactApplicationContext context) {
        super(context);
    }

    @Override
    public String getName() {
        return "Seru24Recorder";
    }

    @ReactMethod
    public synchronized void start(Promise promise) {
        discard();
        try {
            File dir = new File(getReactApplicationContext().getCacheDir(), "voice");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("Folder sementara gagal dibuat");
            file = new File(dir, "rec-" + System.currentTimeMillis() + ".m4a");

            MediaRecorder created = Build.VERSION.SDK_INT >= 31
                ? new MediaRecorder(getReactApplicationContext())
                : new MediaRecorder();
            created.setAudioSource(MediaRecorder.AudioSource.MIC);
            created.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            created.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            created.setAudioChannels(1);
            created.setAudioSamplingRate(16_000);
            created.setAudioEncodingBitRate(32_000);
            created.setMaxDuration(MAX_DURATION_MS);
            created.setOnInfoListener((r, what, extra) -> {
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) {
                    getReactApplicationContext()
                        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                        .emit(LIMIT_EVENT, null);
                }
            });
            created.setOutputFile(file.getAbsolutePath());
            created.prepare();
            created.start();
            recorder = created;
            startedAt = System.currentTimeMillis();
            promise.resolve(null);
        } catch (Exception e) {
            discard();
            promise.reject("record_error", "Mikrofon tidak bisa dipakai: " + e.getMessage(), e);
        }
    }

    /** Hentikan dan kembalikan {path, durationMs, size}; terlalu pendek (di bawah 1 detik) = ditolak dan berkas dihapus. */
    @ReactMethod
    public synchronized void stop(Promise promise) {
        if (recorder == null || file == null) {
            promise.reject("not_recording", "Tidak sedang merekam");
            return;
        }
        long duration = System.currentTimeMillis() - startedAt;
        File result = file;
        try {
            recorder.stop();
        } catch (RuntimeException e) {
            discard();
            promise.reject("too_short", "Rekaman terlalu pendek");
            return;
        }
        // berkas sudah milik JS (dihapus lewat deleteCached): jangan ikut terhapus oleh start()/cancel() berikutnya
        file = null;
        release();
        if (duration < MIN_DURATION_MS || !result.isFile() || result.length() == 0) {
            result.delete();
            promise.reject("too_short", "Rekaman terlalu pendek");
            return;
        }
        WritableMap map = Arguments.createMap();
        map.putString("path", result.getAbsolutePath());
        map.putDouble("durationMs", duration);
        map.putDouble("size", result.length());
        promise.resolve(map);
    }

    /** Batalkan: rekaman dihentikan dan berkasnya dihapus. */
    @ReactMethod
    public synchronized void cancel() {
        discard();
    }

    private void release() {
        if (recorder != null) {
            try {
                recorder.release();
            } catch (RuntimeException ignored) {
                // sudah dilepas
            }
        }
        recorder = null;
    }

    private void discard() {
        if (recorder != null) {
            try {
                recorder.stop();
            } catch (RuntimeException ignored) {
                // belum sempat merekam
            }
        }
        release();
        if (file != null) file.delete();
        file = null;
    }
}
