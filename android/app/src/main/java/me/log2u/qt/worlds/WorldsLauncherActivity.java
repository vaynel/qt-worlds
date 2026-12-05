package me.log2u.qt.worlds;

import android.content.Intent;
import android.os.Bundle;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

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
}
