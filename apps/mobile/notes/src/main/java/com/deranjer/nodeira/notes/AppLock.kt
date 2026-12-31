package com.deranjer.nodeira.notes

import android.app.KeyguardManager
import android.content.SharedPreferences
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.view.WindowManager.LayoutParams.FLAG_SECURE
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle

internal val LocalAppLock = staticCompositionLocalOf<PrivateActivity> { error("Missing app lock") }

// Each entry point needs its own grant. Never serialize a successful authentication.
abstract class PrivateActivity : ComponentActivity(), SharedPreferences.OnSharedPreferenceChangeListener {
    private val prefs by lazy { getSharedPreferences("privacy", MODE_PRIVATE) }
    private val keyguard by lazy { getSystemService(KeyguardManager::class.java) }
    var lockEnabled by mutableStateOf(false)
        private set
    private var locked by mutableStateOf(true)
    private var pending by mutableStateOf<CancellationSignal?>(null)
    private var problem by mutableStateOf("")
    private var credentialSetting: Boolean? = null
    private val confirmCredential = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        // Ignore a result delivered to a recreated activity without a live request.
        if (pending == null || Build.VERSION.SDK_INT >= 30) return@registerForActivityResult
        val setting = credentialSetting
        pending = null
        credentialSetting = null
        if (result.resultCode == RESULT_OK) authenticated(setting)
        else report("Authentication canceled.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs.registerOnSharedPreferenceChangeListener(this)
        applyPolicy()
    }

    private fun applyPolicy() {
        lockEnabled = prefs.getBoolean("lock", false)
        locked = lockEnabled
        if (lockEnabled) window.addFlags(FLAG_SECURE) else window.clearFlags(FLAG_SECURE)
    }

    override fun onSharedPreferenceChanged(prefs: SharedPreferences, key: String?) {
        if (key == "lock" || key == null) applyPolicy()
    }

    override fun onPause() {
        if (lockEnabled) locked = true
        super.onPause()
    }

    override fun onDestroy() {
        prefs.unregisterOnSharedPreferenceChangeListener(this)
        val signal = pending
        pending = null
        signal?.cancel()
        super.onDestroy()
    }

    fun lockNow() { locked = lockEnabled }
    fun changeLock() = authenticate(!lockEnabled)

    private fun report(text: String) {
        problem = text
        if (!locked) Toast.makeText(this, text, Toast.LENGTH_LONG).show()
    }

    private fun authenticated(setting: Boolean?) {
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) || keyguard.isKeyguardLocked) return
        if (setting != null) {
            if (!prefs.edit().putBoolean("lock", setting).commit()) {
                prefs.edit().putBoolean("lock", !setting).apply()
                report("Could not save the lock setting. Check available storage.")
                return
            }
            Toast.makeText(this, if (setting) "App lock enabled" else "App lock disabled",
                Toast.LENGTH_SHORT).show()
        }
        locked = false
    }

    @Suppress("DEPRECATION")
    private fun authenticate(setting: Boolean? = null) {
        if (pending != null) return
        if (!keyguard.isDeviceSecure) {
            report("Set a PIN, pattern or password in Android Settings first.")
            return
        }
        problem = ""
        val signal = CancellationSignal()
        pending = signal
        val title = when (setting) {
            true -> "Enable Nodeira app lock"
            false -> "Disable Nodeira app lock"
            null -> "Unlock Nodeira"
        }
        try {
            if (Build.VERSION.SDK_INT < 30) {
                // Android 10 opens Settings for a device PIN. Its biometric
                // callback can fire while this activity is still stopped.
                val intent = checkNotNull(keyguard.createConfirmDeviceCredentialIntent(title, null))
                credentialSetting = setting
                confirmCredential.launch(intent)
                return
            }
            val builder = BiometricPrompt.Builder(this).setTitle(title)
                .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL)
            builder.build().authenticate(signal, mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationError(code: Int, message: CharSequence) {
                    if (pending !== signal) return
                    pending = null
                    report(message.toString())
                }

                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (pending !== signal) return
                    pending = null
                    authenticated(setting)
                }
            })
        } catch (_: RuntimeException) {
            credentialSetting = null
            pending = null
            report("Android authentication is unavailable. Try again.")
        }
    }

    @Composable
    protected fun PrivateContent(content: @Composable () -> Unit) {
        val state = rememberSaveableStateHolder()
        if (locked) {
            Column(Modifier.fillMaxSize().safeDrawingPadding().padding(32.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp, Alignment.CenterVertically),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Outlined.Lock, null, Modifier.size(36.dp), tint = Mint)
                Text("Nodeira is locked", style = MaterialTheme.typography.headlineSmall)
                if (problem.isNotBlank()) Text(problem, color = Peach)
                Button(enabled = pending == null, onClick = { authenticate() }) { Text("Unlock") }
            }
        } else {
            CompositionLocalProvider(LocalAppLock provides this) {
                state.SaveableStateProvider("private") { content() }
            }
        }
    }
}
