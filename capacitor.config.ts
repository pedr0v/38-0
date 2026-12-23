import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'br.com.zero38',
  appName: '38-0',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    // Live updates. This block is COMPILED INTO THE BINARY and cannot itself be changed over the
    // air, so it has to be right before the first store submission.
    CapacitorUpdater: {
      // Both store binaries receive the platform-enabled production channel.
      defaultChannel: 'production',
      // Check and download in the background, emit `updateAvailable`, and never swap the bundle on
      // its own. src/ota.ts decides when it is safe to apply — never mid-draft, mid-broadcast,
      // mid-purchase or mid-auth. Deliberately NOT setMultiDelay({kind:'kill'}): that is global
      // native state, and a screen that unmounts via a crash without calling cancelDelay() leaves
      // the device permanently unable to receive updates — the rollback lever dies in exactly the
      // devices that need it most.
      autoUpdate: 'onlyDownload',
      // A store update wipes OTA bundles and returns the device to the builtin one. Paired rule:
      // never submit a binary built from a tree older than the live OTA release, or updating from
      // the store becomes a downgrade.
      resetWhenUpdate: true,
      // Looser than the 10s default because the app code-splits into 13 lazy chunks and a cold
      // start on a bad connection can legitimately outrun 10s. Too tight here means healthy
      // bundles get auto-reverted on slow networks.
      appReadyTimeout: 15000,
      // In seconds. On iOS this is not only a wait for an answer: the plugin cancels every download
      // responseTimeout + 5 s after it starts, even while data is arriving, and starts from zero next
      // time. The default (20) cannot fetch the ~9 MB bundle below 2.9 Mbit/s; 240 does at 0.3 Mbit/s.
      // A check plus a download must stay under the 600 s after which the plugin starts another one.
      responseTimeout: 240,
      keepUrlPathAfterReload: true,
      // NOTE: autoSplashscreen is deliberately NOT set. The plugin only honours it under
      // autoUpdate 'atInstall'/'always'/'onLaunch' (or the deprecated directUpdate), so with
      // 'onlyDownload' it would be dead config that reads as if the plugin owned the splash.
      // configureNativeChrome() already hides it (src/nativeChrome.ts) and keeps doing so.
    },
    StatusBar: {
      overlaysWebView: false,
      style: 'LIGHT',
      backgroundColor: '#f1e7d3',
    },
    SplashScreen: {
      launchAutoHide: false,
      launchShowDuration: 450,
      launchFadeOutDuration: 180,
      backgroundColor: '#f4efe2',
      showSpinner: false,
    },
    // Push notifications (src/pushNotifications.ts). A push that arrives with the app open shows as
    // a banner too, with sound, and stays in the notification list. No badge: the app never sets
    // an icon count.
    PushNotifications: {
      presentationOptions: ['banner', 'list', 'sound'],
    },
  },
  ios: {
    scheme: 'App',
  },
  android: {
    buildOptions: {
      releaseType: 'AAB',
    },
  },
}

export default config
