import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'FlagSight Studio - Drift Guardian & VariantLens',
  description: 'Proactive Flagsmith Feature Flag Health, Zombie Drift Detection & A11y Visual Testing',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="antialiased selection:bg-emerald-500 selection:text-black">
        {children}
      </body>
    </html>
  );
}
