import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Diez | Privacy policy', robots: { index: false } };

const H = ({ children }: { children: React.ReactNode }) => <h2 className="font-bold text-lg text-black mt-7 mb-2">{children}</h2>;

export default function GrowPrivacyPage() {
  return (
    <main className="min-h-screen font-montserrat text-black px-5 py-10">
      <div className="mx-auto w-full max-w-xl text-[15px] leading-relaxed font-medium text-[#333]">
        <h1 className="font-black uppercase text-3xl leading-none text-black">Privacy policy</h1>
        <p className="mt-2 text-[#666] text-sm">For the free course signup at diez.gg/grow. Last updated 26 December 2026.</p>

        <H>Who is responsible</H>
        <p>Diez (diez.gg), based in Spain. To ask anything about your data, email hello@diez.gg.</p>

        <H>What I collect</H>
        <ul className="list-disc pl-5 space-y-1">
          <li>Your first name and email address.</li>
          <li>Your answer to the optional question, if you give one.</li>
          <li>The date you signed up and the words you agreed to under the button.</li>
          <li>Where you came from (for example Instagram) and your country.</li>
        </ul>

        <H>Counting visits</H>
        <p>I count how many people open the page and where they came from. This uses no cookies and stores nothing on your device. Your IP address and browser type are turned into a one-day code that cannot be traced back to you, used only to avoid counting you twice, and deleted after two days. The legal basis is my legitimate interest in knowing whether the page works (Article 6(1)(f) GDPR).</p>

        <H>Why, and on what basis</H>
        <p>To send you the free course when it is out, and other emails from Diez about growing on social media, which can include paid offers. The legal basis is your consent (Article 6(1)(a) GDPR), given by signing up, where the words under the button say what you agree to.</p>

        <H>Changing your mind</H>
        <p>Every email has an unsubscribe link. You can also email hello@diez.gg and I will remove you. Withdrawing consent does not affect emails sent before that.</p>

        <H>How long I keep it</H>
        <p>Until you unsubscribe or ask me to delete it. If the list is no longer used, it is deleted.</p>

        <H>Who else handles it</H>
        <p>The signup list is stored with Vercel, which hosts this website, and emails are sent through an email service. Both only act on my instructions. Some of them are in the United States, where transfers are covered by the EU standard contractual clauses or the EU-US Data Privacy Framework. I do not sell your data or share it with anyone else.</p>

        <H>Your rights</H>
        <p>You can ask to see, correct, delete or receive a copy of your data, and to limit or object to its use. Email hello@diez.gg. You can also complain to the Spanish data protection authority, the AEPD (aepd.es).</p>
      </div>
    </main>
  );
}
