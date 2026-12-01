package com.granilert.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GranilertPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
