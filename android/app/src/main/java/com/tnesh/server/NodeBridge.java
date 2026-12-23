package com.tnesh.server;

/** The embedded Node.js runtime. It can only be started once per app process. */
final class NodeBridge {
    static {
        System.loadLibrary("native-lib");
        System.loadLibrary("node");
    }

    static native int startNode(String[] args, String logPath);

    private NodeBridge() {}
}
