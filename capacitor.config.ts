export interface CapacitorAppConfig {
  readonly appId: string;
  readonly appName: string;
  readonly webDir: string;
  readonly server?: {
    readonly androidScheme?: 'https' | 'http';
    readonly iosScheme?: string;
  };
  readonly ios?: {
    readonly contentInset?: 'automatic' | 'scrollableAxes' | 'never' | 'always';
  };
}

const config: CapacitorAppConfig = {
  appId: 'ru.ziu9.trolleybussim',
  appName: 'Троллейбус ЗиУ-682',
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  },
  ios: {
    contentInset: 'never'
  }
};

export default config;
