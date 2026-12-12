package com.hai.aiask.android;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle state) {
        registerPlugin(ModelPagePlugin.class);
        super.onCreate(state);
    }
}
