'use client';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

function LoginForm() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next') || '/admin';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError('');
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (res.ok) {
      router.push(next);
    } else {
      setError('Wrong username or password');
      setLoading(false);
    }
  }

  return (
    <div className="studio min-h-screen flex items-center justify-center px-4 py-10">
      <form onSubmit={handleSubmit} className="panel w-full max-w-sm p-8 shadow-[0_24px_60px_rgba(60,30,130,0.10)]">
        <p className="text-lg font-black tracking-tight">diez.gg <span className="font-semibold text-dim">Studio</span></p>
        <h1 className="text-2xl font-extrabold tracking-tight mt-6 mb-5">Log in</h1>
        <label className="block text-sm font-semibold">Username
          <input type="text" value={username} onChange={e => setUsername(e.target.value)} className="field mt-1.5" autoFocus autoComplete="username" required />
        </label>
        <label className="block text-sm font-semibold mt-4">Password
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} className="field mt-1.5" autoComplete="current-password" required />
        </label>
        {error && <p role="alert" className="text-sm font-semibold text-red-700 mt-4">{error}</p>}
        <button type="submit" disabled={loading} className="btn-primary w-full !min-h-[48px] mt-6">{loading ? 'Logging in…' : 'Log in'}</button>
      </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
