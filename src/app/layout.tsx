import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/components/AuthProvider";
import { Navbar } from "@/components/Navbar";

export const metadata: Metadata = {
  title: "FindBack AI — Intelligent Lost & Found Detective",
  description:
    "Lost something? Let AI find the connection. Multimodal lost-and-found matching, secure ownership verification, and agentic item recovery.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col bg-slate-50 text-slate-900 antialiased">
        <AuthProvider>
          <Navbar />
          <main
            id="main-content"
            tabIndex={-1}
            className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6"
          >
            {children}
          </main>
          <footer className="border-t border-slate-200 bg-white py-6 text-sm text-slate-600">
            <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-3 px-4 sm:flex-row sm:items-center sm:px-6">
              <p>
                <strong className="font-semibold text-slate-900">
                  FindBack AI
                </strong>{" "}
                — Campus &amp; Event Lost &amp; Found Detective
              </p>
              <p className="text-xs text-slate-500">
                AI similarity scores never authorize handover alone. Ownership
                verification and human confirmation are always enforced.
              </p>
            </div>
          </footer>
        </AuthProvider>
      </body>
    </html>
  );
}
