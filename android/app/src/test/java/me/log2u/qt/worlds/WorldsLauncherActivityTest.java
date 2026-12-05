package me.log2u.qt.worlds;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.app.AlertDialog;
import android.app.Application;
import android.content.ComponentName;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.widget.TextView;

import com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAlertDialog;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class WorldsLauncherActivityTest {
    private final Application app = RuntimeEnvironment.getApplication();

    private ActivityController<WorldsLauncherActivity> launchFromIcon() {
        shadowOf(app).checkActivities(true);
        Intent intent = Intent.makeMainActivity(new ComponentName(app, WorldsLauncherActivity.class))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return Robolectric.buildActivity(WorldsLauncherActivity.class, intent).setup();
    }

    @Test
    public void browserHelperCanDisableItsRegisteredSettingsActivityAtStartup() throws Exception {
        PackageManager pm = app.getPackageManager();
        ComponentName settings = new ComponentName(app, ManageDataLauncherActivity.class);
        assertNotNull(pm.getActivityInfo(settings, PackageManager.MATCH_DISABLED_COMPONENTS));
        try (ActivityController<WorldsLauncherActivity> activity = launchFromIcon()) {
            assertEquals(PackageManager.COMPONENT_ENABLED_STATE_DISABLED, pm.getComponentEnabledSetting(settings));
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            assertTrue(dialog.isShowing());
            TextView message = dialog.findViewById(android.R.id.message);
            assertEquals(app.getString(R.string.browser_required), message.getText().toString());
            assertFalse(activity.get().isFinishing());
        }
    }

    @Test
    public void iconOpensTheWorldInAnHttpsBrowserWithoutCustomTabs() {
        ComponentName browser = new ComponentName("example.browser", "example.browser.BrowserActivity");
        shadowOf(app.getPackageManager()).addActivityIfNotPresent(browser).exported = true;
        IntentFilter filter = new IntentFilter(Intent.ACTION_VIEW);
        filter.addCategory(Intent.CATEGORY_BROWSABLE);
        filter.addCategory(Intent.CATEGORY_DEFAULT);
        filter.addDataScheme("https");
        shadowOf(app.getPackageManager()).addIntentFilterForActivity(browser, filter);

        try (ActivityController<WorldsLauncherActivity> activity = launchFromIcon()) {
            Intent opened = shadowOf(activity.get()).getNextStartedActivity();
            assertNotNull(opened);
            assertEquals(Intent.ACTION_VIEW, opened.getAction());
            assertEquals("https://qt.log2u.me/", opened.getDataString());
            assertTrue(activity.get().isFinishing());
        }
    }
}
