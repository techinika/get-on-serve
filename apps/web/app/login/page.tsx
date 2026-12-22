import { Suspense } from "react";
import Link from "next/link";
import { LoginForm } from "@/components/LoginForm";
import { Logo } from "@/components/Logo";

export default function LoginPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6">
      <Link href="/" className="pb-8" aria-label="Serve home">
        <Logo />
      </Link>

      <div className="card">
        <h1 className="pb-1 text-xl font-semibold">Sign in</h1>
        <p className="pb-6 text-sm text-muted">
          We email you a sign-in link — no password to remember or leak.
        </p>
        {/* useSearchParams needs a Suspense boundary to keep this page static. */}
        <Suspense fallback={<div className="h-24" />}>
          <LoginForm />
        </Suspense>
      </div>

      <p className="pt-6 text-center text-xs text-muted">
        New accounts get $0.25 of free credit. No card required.
      </p>
    </main>
  );
}
