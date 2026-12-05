package me.log2u.qt.worlds;

import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;

import com.google.androidbrowserhelper.trusted.LauncherActivity;
import com.google.androidbrowserhelper.trusted.TwaLauncher;

public final class WorldsLauncherActivity extends LauncherActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // This launcher always opens the world entrance. Keep Android's task
        // flags for resume, and let Browser Helper use the manifest's default URL.
        Intent entrance = Intent.makeMainActivity(getComponentName());
        entrance.setFlags(getIntent().getFlags());
        setIntent(entrance);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected TwaLauncher.FallbackStrategy getFallbackStrategy() {
        return (context, builder, provider, onLaunched) -> {
            if (provider != null) {
                try {
                    TwaLauncher.CCT_FALLBACK_STRATEGY.launch(context, builder, provider, onLaunched);
                    return;
                } catch (ActivityNotFoundException | SecurityException unavailable) {
                    // A browser can be disabled after Browser Helper selects it.
                }
            }
            Log.i("QTWorldsLauncher", "Trying the system HTTPS handler");
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, builder.getUri())
                        .addCategory(Intent.CATEGORY_BROWSABLE));
                if (onLaunched != null) onLaunched.run();
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                Log.w("QTWorldsLauncher", "No accessible HTTPS handler");
                AlertDialog dialog = new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                        .setTitle(R.string.app_name)
                        .setMessage(R.string.browser_required)
                        .setPositiveButton(android.R.string.ok, null)
                        .create();
                dialog.setOnDismissListener(ignored -> finish());
                dialog.show();
            }
        };
    }
}
