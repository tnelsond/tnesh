#include <jni.h>
#include <android/log.h>
#include <pthread.h>
#include <unistd.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include "node.h"

// Node's stdout / stderr go to logcat (tag "tnesh") and to a log file the app shows.
static int pipeFds[2];
static FILE *logFile = nullptr;

static void *logThread(void *) {
    char buf[2048];
    ssize_t n;
    while ((n = read(pipeFds[0], buf, sizeof buf - 1)) > 0) {
        buf[n] = 0;
        __android_log_write(ANDROID_LOG_INFO, "tnesh", buf);
        if (logFile) { fwrite(buf, 1, n, logFile); fflush(logFile); }
    }
    return nullptr;
}

static void redirectOutput(const char *logPath) {
    setvbuf(stdout, nullptr, _IONBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
    if (logPath) logFile = fopen(logPath, "w");
    pipe(pipeFds);
    dup2(pipeFds[1], STDOUT_FILENO);
    dup2(pipeFds[1], STDERR_FILENO);
    pthread_t t;
    pthread_create(&t, nullptr, logThread, nullptr);
    pthread_detach(t);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_tnesh_server_NodeBridge_startNode(JNIEnv *env, jclass, jobjectArray arguments, jstring logPath) {
    const char *lp = env->GetStringUTFChars(logPath, nullptr);
    redirectOutput(lp);
    env->ReleaseStringUTFChars(logPath, lp);

    // node::Start wants every argv string in one contiguous block
    jsize argc = env->GetArrayLength(arguments);
    std::vector<std::string> args;
    size_t total = 0;
    for (jsize i = 0; i < argc; i++) {
        auto s = (jstring) env->GetObjectArrayElement(arguments, i);
        const char *c = env->GetStringUTFChars(s, nullptr);
        args.emplace_back(c);
        total += args.back().size() + 1;
        env->ReleaseStringUTFChars(s, c);
    }
    char *block = (char *) calloc(total, 1);
    std::vector<char *> argv;
    char *p = block;
    for (auto &a : args) { memcpy(p, a.c_str(), a.size()); argv.push_back(p); p += a.size() + 1; }
    return jint(node::Start(argc, argv.data()));
}
