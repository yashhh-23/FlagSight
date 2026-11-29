import type { Metadata } from 'next';
import './globals.css';
import { Suspense } from 'react';

export const metadata: Metadata = {
  title: 'FlagSight Demo App - SaaS Checkout Storefront',
  description: 'Sample App demonstrating Flagsmith flags, intentional a11y contrast variations, and zombie drift',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="antialiased font-sans">
        <Suspense fallback={<div className="p-4 text-slate-400">Loading...</div>}>
          {children}
        </Suspense>
      </body>
    </html>
  );
}
