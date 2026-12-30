plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val signingFile = providers.environmentVariable("NODEIRA_KEYSTORE_FILE").orNull

android {
    namespace = "com.deranjer.nodeira.notes"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.deranjer.nodeira.notes"
        manifestPlaceholders["appLabel"] = "Nodeira Notes"
        minSdk = 29
        targetSdk = 36
        versionCode = 17
        versionName = "0.10.0"
    }
    signingConfigs {
        if (signingFile != null) {
            create("production") {
                storeFile = file(signingFile)
                storePassword = providers.environmentVariable("NODEIRA_KEYSTORE_PASSWORD").get()
                keyAlias = "nodeira-notes"
                keyPassword = storePassword
            }
        }
    }
    buildTypes {
        getByName("release") {
            applicationIdSuffix = ".production"
            signingConfig = signingConfigs.findByName("production")
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
        create("pilot") {
            manifestPlaceholders["appLabel"] = "Nodeira Pilot"
            signingConfig = signingConfigs.getByName("debug")
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    sourceSets["main"].assets.srcDir("../../../packages/plugin-spec/bundled")
    sourceSets["test"].resources.srcDir("../../../packages/plugin-spec/bundled")
    buildFeatures { compose = true; buildConfig = true }
}

dependencies {
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.errorprone:error_prone_annotations:2.28.0")
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    testImplementation("junit:junit:4.13.2")
}
