import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "cafe.yuebai.dayflow",
  appName: "Dayflow",
  webDir: "mobile-dist",
  server: {
    androidScheme: "https",
  },
  android: {
    allowMixedContent: false,
  },
  plugins: {
    App: {
      enableEdgeGestureHandler: true,
    },
  },
};

export default config;
