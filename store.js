// Data storage: Supabase in the cloud, or this browser only (demo mode) until config.js is filled in.
import { createClient } from "./vendor/supabase.js";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

export const configured = Boolean(SUPABASE_URL && SUPABASE_KEY && !SUPABASE_URL.includes("YOUR_"));

export function makeStore() { return configured ? cloudStore() : demoStore(); }

function cloudStore() {
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  let channel = null;
  const T = "organiser";
  return {
    demo: false,
    async session() { return (await sb.auth.getSession()).data.session; },
    async signIn(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      return data.session;
    },
    async signOut() { if (channel) sb.removeChannel(channel); await sb.auth.signOut(); },
    onSignedOut(cb) { sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") cb(); }); },
    async load() {
      const { data, error } = await sb.from(T).select("data, rev").maybeSingle();
      if (error) throw error;
      return data;
    },
    async create(payload) {
      const { data, error } = await sb.from(T).insert({ data: payload, rev: 1 }).select("rev").single();
      if (error) throw error;
      return data.rev;
    },
    // Saves only if nobody else saved since `rev`. Returns the new rev, or null on a clash.
    async update(payload, rev) {
      const { data, error } = await sb.from(T)
        .update({ data: payload, rev: rev + 1, updated_at: new Date().toISOString() })
        .eq("rev", rev).select("rev");
      if (error) throw error;
      return data.length ? data[0].rev : null;
    },
    subscribe(userId, cb) {
      channel = sb.channel("organiser-" + userId)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: T, filter: `user_id=eq.${userId}` }, p => cb(p.new))
        .subscribe();
    },
  };
}

function demoStore() {
  const KEY = "lo-demo-row";
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } };
  const write = row => { try { localStorage.setItem(KEY, JSON.stringify(row)); } catch (e) { /* storage off */ } };
  return {
    demo: true,
    async session() { return { user: { id: "demo", email: "Demo mode" } }; },
    async signIn() { return this.session(); },
    async signOut() {},
    onSignedOut() {},
    async load() { return read(); },
    async create(payload) { write({ data: payload, rev: 1 }); return 1; },
    async update(payload, rev) {
      const row = read();
      if (row && row.rev !== rev) return null;
      write({ data: payload, rev: rev + 1 });
      return rev + 1;
    },
    subscribe() {},
  };
}
