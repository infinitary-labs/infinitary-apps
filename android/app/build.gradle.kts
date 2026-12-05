import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.getinfinitary.android"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.getinfinitary.android"
        // TLS 1.3, which the computer's connection requires, is on from Android 10.
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0-experiment"
    }
    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions {
        // Robolectric reads the app's merged resources, so a test can name a catalog word by its id.
        unitTests.isIncludeAndroidResources = true
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.12.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    // Remote Login: the phone signs in over SSH to ask its computer for a one-use link (docs/android.md, "Joining by its address").
    implementation("org.connectbot:sshlib:2.2.53")
    // The phone's behavior tests run on the JVM against Android's own classes (docs/android.md, "Its tests").
    testImplementation("junit:junit:4.13.2")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("org.robolectric:robolectric:4.16.1")
}

/**
 * The app reads the iPhone app's own typefaces and card runtime and the shared message catalog where they live, so
 * Android never holds a second copy that could drift (docs/android.md).
 */
val repoRoot: File = rootDir.parentFile
val catalogLanguages = mapOf(
    "en" to "values", "ar" to "values-ar", "de" to "values-de", "es" to "values-es", "fr" to "values-fr",
    "ja" to "values-ja", "ko" to "values-ko", "pt-BR" to "values-b+pt+BR",
    "zh-Hans" to "values-b+zh+Hans", "zh-Hant" to "values-b+zh+Hant",
)

abstract class SharedResources : DefaultTask() {
    @get:InputDirectory abstract val catalog: DirectoryProperty
    @get:InputFile abstract val wanted: RegularFileProperty
    @get:InputDirectory abstract val fonts: DirectoryProperty
    @get:InputFile abstract val appIcon: RegularFileProperty
    @get:Input abstract val languages: MapProperty<String, String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun write() {
        val out = outputDir.get().asFile
        out.deleteRecursively()
        val keys = wanted.get().asFile.readLines().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }
        for ((language, folder) in languages.get()) {
            val messages = mutableMapOf<String, Any?>()
            catalog.get().asFile.resolve(language).listFiles { file -> file.extension == "json" }!!.sortedBy { it.name }
                .forEach { file -> @Suppress("UNCHECKED_CAST") messages.putAll(JsonSlurper().parse(file) as Map<String, Any?>) }
            val lines = keys.mapNotNull { key ->
                val entry = messages[key]
                // A plural entry names the value it counts and gives each form, which Android's plurals take by the same names.
                if (entry is Map<*, *> && entry["plural"] != null) {
                    val items = entry.entries.filter { it.key != "plural" && it.value is String }
                        .joinToString("\n") { "        <item quantity=\"${it.key}\">${escape(it.value as String)}</item>" }
                    return@mapNotNull "    <plurals name=\"$key\">\n$items\n    </plurals>"
                }
                val text = entry as? String ?: return@mapNotNull null
                "    <string name=\"$key\">${escape(text)}</string>"
            }
            val target = out.resolve(folder).apply { mkdirs() }
            target.resolve("strings.xml").writeText(
                "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!-- Written from src/shared/i18n/messages at build time. -->\n<resources>\n${lines.joinToString("\n")}\n</resources>\n"
            )
        }
        val fontDir = out.resolve("font").apply { mkdirs() }
        fonts.get().asFile.resolve("SpaceGrotesk.ttf").copyTo(fontDir.resolve("space_grotesk.ttf"))
        fonts.get().asFile.resolve("JetBrainsMono.ttf").copyTo(fontDir.resolve("jetbrains_mono.ttf"))
        val icon = out.resolve("mipmap-xxxhdpi").apply { mkdirs() }
        appIcon.get().asFile.copyTo(icon.resolve("ic_launcher.png"))
    }

    private fun escape(text: String): String {
        val body = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\\", "\\\\").replace("'", "\\'").replace("\"", "\\\"").replace("\n", "\\n")
        return if (body.startsWith("@") || body.startsWith("?")) "\\$body" else body
    }
}

abstract class CardRuntime : DefaultTask() {
    @get:InputDirectory abstract val source: DirectoryProperty
    @get:InputFile abstract val licenses: RegularFileProperty
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val out = outputDir.get().asFile
        out.deleteRecursively()
        val runtime = out.resolve("card").apply { mkdirs() }
        source.get().asFile.listFiles()!!.filter { it.name == "CardHost.generated.js" || it.extension == "woff2" }
            .forEach { it.copyTo(runtime.resolve(it.name)) }
        licenses.get().asFile.copyTo(out.resolve("Font-licenses.txt"))
    }
}

/** The computer's own Settings rules and words, as the iPhone app bundles them: read from that copy so the phone never holds a second. */
abstract class SettingsRuntime : DefaultTask() {
    @get:InputFile abstract val script: RegularFileProperty
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val out = outputDir.get().asFile
        out.deleteRecursively()
        script.get().asFile.copyTo(out.resolve("settings").apply { mkdirs() }.resolve("SettingsWords.generated.js"))
    }
}

/** The design skill's colors and lengths as Kotlin, read from the same token files the iPhone's theme generator reads. */
abstract class DesignTokens : DefaultTask() {
    @get:InputDirectory abstract val tokens: DirectoryProperty
    @get:InputFile abstract val colorThemes: RegularFileProperty
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun write() {
        val dir = tokens.get().asFile
        val (dark, light) = dir.resolve("colors.css").readText().split("[data-theme=\"light\"]{").let { it[0] to it[1] }
        val names = mapOf(
            "background" to "bg-0", "panel" to "bg-1", "surface" to "bg-2", "raised" to "bg-3", "line" to "line-1",
            "lineStrong" to "line-2", "text" to "fg-1", "secondary" to "fg-2", "muted" to "fg-3", "accent" to "accent",
            "accentDim" to "accent-dim", "ok" to "ok", "warning" to "warn", "danger" to "danger", "captain" to "captain",
            "idle" to "idle",
        )
        // Dark and Light keep the fixed near-black the window's colors.css names for words on the accent.
        val onAccent = Regex("SHIPPED_ON_ACCENT = \"(#[0-9a-fA-F]{6})\"").find(colorThemes.get().asFile.readText())?.groupValues?.get(1)
            ?: throw GradleException("Missing SHIPPED_ON_ACCENT")
        fun palette(scope: String) = "Palette(" + names.entries.joinToString(", ") { (name, token) ->
            val value = Regex("--$token:([^;]+);").find(scope)?.groupValues?.get(1)?.trim() ?: throw GradleException("Missing $token")
            "$name = ${argb(value)}"
        } + ", onAccent = ${argb(onAccent)})"
        val geometry = listOf("spacing.css", "effects.css").joinToString("\n") { dir.resolve(it).readText() }
        val lengths = mapOf("space2" to "space-2", "space3" to "space-3", "space4" to "space-4", "space5" to "space-5",
            "controlRadius" to "radius-m", "cardRadius" to "radius-l").entries.joinToString("\n") { (name, token) ->
            val value = Regex("--$token:([\\d.]+)px;").find(geometry)?.groupValues?.get(1) ?: throw GradleException("Missing $token")
            "    val $name = ${value}.dp"
        }
        val out = outputDir.get().asFile.apply { deleteRecursively(); mkdirs() }
        out.resolve("DesignTokens.kt").writeText("""
            |// Written from .claude/skills/infinitary-design/tokens at build time.
            |package com.getinfinitary.android.ui
            |
            |import androidx.compose.ui.graphics.Color
            |import androidx.compose.ui.unit.dp
            |
            |data class Palette(${names.keys.joinToString(", ") { "val $it: Color" }}, val onAccent: Color)
            |
            |object DesignTokens {
            |    val dark = ${palette(dark)}
            |    val light = ${palette(light)}
            |$lengths
            |}
            |""".trimMargin())
    }

    private fun argb(value: String): String {
        Regex("^#([0-9a-fA-F]{6})$").find(value)?.let { return "Color(0xFF${it.groupValues[1].uppercase()})" }
        val rgba = Regex("^rgba\\((\\d+), ?(\\d+), ?(\\d+), ?([\\d.]+)\\)$").find(value) ?: throw GradleException("Not a direct color: $value")
        val (r, g, b, a) = rgba.destructured
        return "Color($r, $g, $b, ${(a.toDouble() * 255).toInt()})"
    }
}

val designTokens = tasks.register<DesignTokens>("designTokens") {
    tokens.set(repoRoot.resolve(".claude/skills/infinitary-design/tokens"))
    colorThemes.set(repoRoot.resolve("src/shared/colorThemes.ts"))
    outputDir.set(layout.buildDirectory.dir("generated/shared/kotlin"))
}

val sharedResources = tasks.register<SharedResources>("sharedResources") {
    catalog.set(repoRoot.resolve("src/shared/i18n/messages"))
    wanted.set(file("strings.txt"))
    fonts.set(repoRoot.resolve("ios/Infinitary/InfinitaryApp/Fonts"))
    appIcon.set(repoRoot.resolve("ios/Infinitary/InfinitaryApp/Assets.xcassets/AppIcon.appiconset/AppIcon.png"))
    languages.set(catalogLanguages)
    outputDir.set(layout.buildDirectory.dir("generated/shared/res"))
}
val cardRuntime = tasks.register<CardRuntime>("cardRuntime") {
    source.set(repoRoot.resolve("ios/Infinitary/InfinitaryApp/CardAssets"))
    licenses.set(repoRoot.resolve("ios/Infinitary/InfinitaryApp/Fonts/Font-licenses.txt"))
    outputDir.set(layout.buildDirectory.dir("generated/shared/assets"))
}

val settingsRuntime = tasks.register<SettingsRuntime>("settingsRuntime") {
    script.set(repoRoot.resolve("ios/Infinitary/InfinitaryApp/SettingsWords.generated.js"))
    outputDir.set(layout.buildDirectory.dir("generated/settings/assets"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(settingsRuntime, SettingsRuntime::outputDir)
        variant.sources.res?.addGeneratedSourceDirectory(sharedResources, SharedResources::outputDir)
        variant.sources.assets?.addGeneratedSourceDirectory(cardRuntime, CardRuntime::outputDir)
        variant.sources.kotlin?.addGeneratedSourceDirectory(designTokens, DesignTokens::outputDir)
    }
}
