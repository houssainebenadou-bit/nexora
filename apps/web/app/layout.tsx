import './globals.css';
import type { Metadata, Viewport } from 'next';
export const metadata: Metadata = {
  title: "NEXORA | Plateforme d'opérations d'entreprise",
  description: "Plateforme d'opérations d'entreprise — inventaire, ventes, clients et copilote IA.",
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'NEXORA',
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};
export const viewport: Viewport = {
  themeColor: '#0a0d13',
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // French is the default locale; the client updates <html lang> when the
  // user switches to English (persisted in localStorage).
  return <html lang="fr"><body>{children}</body></html>;
}
