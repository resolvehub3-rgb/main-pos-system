import {useState} from 'react';
import {
  CONTACT,
  CONTACT_PENDING,
  buildMailtoLink,
  buildWhatsAppLink,
} from '../config/contact';
import {getCommerceAuth, readCommerceEnv} from '../lib/commerceClient';
import {Reveal} from './Reveal';

const ENQUIRY_TOPICS = [
  {
    id: 'activation',
    label: 'Shop Setup & 6-Month Plan',
    starter: 'Hello SamTeck Digital, I would like to activate the 6-Month SamTill POS plan for my shop.',
  },
  {
    id: 'sms',
    label: 'Automated SMS Reports',
    starter: 'Hello SamTeck Digital, I would like to learn more about automated shift, daily, and monthly SMS reporting.',
  },
  {
    id: 'hardware',
    label: 'Printers & Scanners',
    starter: 'Hello SamTeck Digital, I need advice on compatible thermal receipt printers and barcode scanners.',
  },
  {
    id: 'general',
    label: 'General Question',
    starter: '',
  },
] as const;

type TopicId = (typeof ENQUIRY_TOPICS)[number]['id'];

export default function Contact() {
  const [selectedTopic, setSelectedTopic] = useState<TopicId>('activation');
  const [message, setMessage] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'success' | 'error'>('idle');
  const [errorText, setErrorText] = useState('');

  const activeTopic = ENQUIRY_TOPICS.find((t) => t.id === selectedTopic) ?? ENQUIRY_TOPICS[0];
  const subject = `SamTill enquiry — ${activeTopic.label}`;
  const body = message.trim() || activeTopic.starter || 'Hello SamTeck Digital,';

  const mailReady = CONTACT.ownerConfirmed && CONTACT.email.trim().length > 0;
  const whatsappReady = CONTACT.ownerConfirmed && CONTACT.whatsapp.trim().length > 0;

  function handleTopicSelect(topicId: TopicId) {
    const previousStarter = activeTopic.starter;
    const nextTopic = ENQUIRY_TOPICS.find((t) => t.id === topicId) ?? ENQUIRY_TOPICS[0];
    setSelectedTopic(topicId);
    if (message.trim() === '' || message.trim() === previousStarter) {
      setMessage(nextTopic.starter);
    }
  }

  async function sendEnquiry() {
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const trimmedMessage = message.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setStatus('error');
      setErrorText('Please enter a valid email address so SamTeck Digital can reply.');
      return;
    }

    setStatus('sending');
    setErrorText('');

    try {
      const apiBase = readCommerceEnv().apiBase;
      const response = await fetch(`${apiBase}/api/contact`, {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({
          name: trimmedName,
          email: trimmedEmail,
          message: `[${activeTopic.label}] ${trimmedMessage}`,
        }),
      });
      if (response.ok) {
        setName('');
        setEmail('');
        setMessage('');
        setStatus('success');
        return;
      }

      // Fallback directly to authenticated Supabase client if configured
      const supabase = getCommerceAuth();
      if (supabase) {
        const {error} = await supabase.from('contact_enquiries').insert({
          name: trimmedName || null,
          email: trimmedEmail || null,
          message: `[${activeTopic.label}] ${trimmedMessage}`,
        });
        if (!error) {
          setName('');
          setEmail('');
          setMessage('');
          setStatus('success');
          return;
        }
      }

      const payload = (await response.json().catch(() => null)) as {message?: string} | null;
      setStatus('error');
      setErrorText(
        payload?.message ??
          'We could not submit your enquiry online right now. Please use Send by email or Chat on WhatsApp below.',
      );
    } catch {
      setStatus('error');
      setErrorText(
        'Could not reach the server. Please use Send by email or Chat on WhatsApp below.',
      );
    }
  }

  return (
    <section
      id="contact"
      className="relative border-t border-navy-100/80 bg-gradient-to-b from-[#eef3fa] via-[#f7f9fc] to-white py-20 lg:py-28"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid items-start gap-12 lg:grid-cols-12 lg:gap-14">
          <Reveal className="lg:col-span-5">
            <p className="text-sm font-bold uppercase tracking-widest text-amber-700">Contact</p>
            <h2 className="mt-3 text-balance text-3xl font-extrabold tracking-tight text-navy-900 sm:text-4xl">
              Talk directly with SamTeck Digital
            </h2>
            <p className="mt-4 text-lg leading-relaxed text-slate-600">
              Ask about activating your shop, hardware compatibility, or automated SMS financial
              reporting — our team in Accra responds directly by email or WhatsApp.
            </p>

            {CONTACT_PENDING && (
              <div
                role="note"
                className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm font-medium leading-relaxed text-amber-900"
              >
                <strong className="font-bold">Contact details pending confirmation.</strong> SamTeck
                Digital&apos;s verified phone number and email have not been provided yet.
              </div>
            )}

            <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              <div className="rounded-2xl border border-navy-200/80 bg-gradient-to-br from-white via-[#f7fafe] to-navy-50/90 p-5 shadow-sm shadow-navy-900/5 transition duration-200 hover:-translate-y-0.5 hover:border-navy-400/70 hover:shadow-md">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-navy-900 text-amber-400">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <path d="m2 7 10 6 10-6" />
                  </svg>
                </span>
                <p className="mt-3.5 text-xs font-bold uppercase tracking-wider text-navy-600">
                  Direct Email
                </p>
                {mailReady ? (
                  <a
                    href={buildMailtoLink(subject, body)}
                    className="mt-1 block truncate text-sm font-extrabold text-navy-900 underline decoration-navy-300 underline-offset-4 hover:text-amber-700 hover:decoration-amber-500"
                  >
                    {CONTACT.email}
                  </a>
                ) : (
                  <p className="mt-1 text-sm font-semibold text-slate-500">To be confirmed</p>
                )}
              </div>

              <div className="rounded-2xl border border-emerald-200/80 bg-gradient-to-br from-white via-[#f4fbf8] to-emerald-50/90 p-5 shadow-sm shadow-emerald-950/5 transition duration-200 hover:-translate-y-0.5 hover:border-emerald-400/70 hover:shadow-md">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-700 text-white">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="currentColor"
                  >
                    <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.2c-.2.7-1.3 1.3-1.9 1.4-.5.1-1.1.1-1.8-.1-.4-.1-1-.3-1.7-.6-3-1.3-4.9-4.3-5-4.5-.2-.2-1.2-1.6-1.2-3s.7-2.1 1-2.4c.2-.3.5-.4.7-.4h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.4 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.2.4-.2.6-.1l2 1c.2.1.4.2.4.3.1.1.1.6-.1 1.1Z" />
                  </svg>
                </span>
                <p className="mt-3.5 text-xs font-bold uppercase tracking-wider text-emerald-800">
                  WhatsApp &amp; Phone
                </p>
                {whatsappReady ? (
                  <a
                    href={buildWhatsAppLink(body)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 block text-sm font-extrabold tabular-nums text-navy-900 underline decoration-emerald-300 underline-offset-4 hover:text-emerald-700"
                  >
                    {CONTACT.phoneDisplay}
                  </a>
                ) : (
                  <p className="mt-1 text-sm font-semibold text-slate-500">To be confirmed</p>
                )}
              </div>

              <div className="rounded-2xl border border-amber-200/80 bg-gradient-to-br from-white via-[#fff9f2] to-amber-50/90 p-5 shadow-sm shadow-amber-900/5 transition duration-200 hover:-translate-y-0.5 hover:border-amber-400/70 hover:shadow-md">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-amber-600 text-white">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
                    <circle cx="12" cy="10" r="3" />
                  </svg>
                </span>
                <p className="mt-3.5 text-xs font-bold uppercase tracking-wider text-amber-800">
                  Office Location
                </p>
                <p className="mt-1 text-sm font-extrabold text-navy-900">
                  {CONTACT.address || 'To be confirmed'}
                </p>
              </div>

              <div className="rounded-2xl border border-indigo-200/75 bg-gradient-to-br from-white via-[#f7f8fc] to-indigo-50/85 p-5 shadow-sm shadow-indigo-950/5 transition duration-200 hover:-translate-y-0.5 hover:border-indigo-400/70 hover:shadow-md">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-700 text-white">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 6v6l4 2" />
                  </svg>
                </span>
                <p className="mt-3.5 text-xs font-bold uppercase tracking-wider text-indigo-800">
                  Support Hours
                </p>
                <p className="mt-1 text-sm font-extrabold text-navy-900">
                  {CONTACT.hours || 'To be confirmed'}
                </p>
              </div>
            </div>

            <div className="mt-7 border-t border-navy-200/70 pt-6">
              <p className="text-xs font-bold uppercase tracking-wider text-navy-700">
                What our team helps with
              </p>
              <ul className="mt-3 space-y-2 text-sm text-slate-600">
                <li>Shop onboarding &amp; 6-month Moolre activation support</li>
                <li>Thermal receipt printer &amp; USB barcode scanner guidance</li>
                <li>Automated shift, daily &amp; monthly SMS report setup</li>
              </ul>
            </div>
          </Reveal>

          <Reveal delayMs={120} className="lg:col-span-7">
            <form
              className="overflow-hidden rounded-3xl border border-navy-200/80 bg-white shadow-xl shadow-navy-950/10"
              onSubmit={(event) => {
                event.preventDefault();
                void sendEnquiry();
              }}
            >
              <div className="bg-gradient-to-r from-navy-950 via-navy-900 to-[#143058] px-6 py-6 text-white sm:px-8">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-widest text-amber-300">
                      SamTeck Digital Desk
                    </p>
                    <h3 className="mt-1 text-xl font-extrabold tracking-tight text-white">
                      Send an enquiry
                    </h3>
                  </div>
                  <span className="text-xs font-semibold text-navy-200">
                    Direct inbox &amp; WhatsApp
                  </span>
                </div>
              </div>

              <div className="p-6 sm:p-8">
                <div>
                  <span className="block text-xs font-bold uppercase tracking-wider text-navy-700">
                    Topic
                  </span>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {ENQUIRY_TOPICS.map((topic) => {
                      const active = topic.id === selectedTopic;
                      return (
                        <button
                          key={topic.id}
                          type="button"
                          onClick={() => handleTopicSelect(topic.id)}
                          className={`whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-bold transition-colors ${
                            active
                              ? 'bg-navy-900 text-white shadow-sm'
                              : 'border border-slate-200 bg-slate-50 text-slate-700 hover:border-navy-300 hover:bg-navy-50/70'
                          }`}
                        >
                          {topic.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-6 grid gap-5 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="enquiry-name"
                      className="block text-sm font-semibold text-navy-900"
                    >
                      Your name (required)
                    </label>
                    <input
                      id="enquiry-name"
                      type="text"
                      required
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="e.g. Kwame Mensah"
                      className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-navy-900 transition focus:border-amber-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="enquiry-email"
                      className="block text-sm font-semibold text-navy-900"
                    >
                      Your email (required)
                    </label>
                    <input
                      id="enquiry-email"
                      type="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="you@yourshop.com"
                      className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-navy-900 transition focus:border-amber-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                    />
                  </div>
                </div>

                <div className="mt-5">
                  <label
                    htmlFor="enquiry-message"
                    className="block text-sm font-semibold text-navy-900"
                  >
                    Message (required)
                  </label>
                  <textarea
                    id="enquiry-message"
                    required
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                    rows={5}
                    placeholder="Tell us about your shop, till setup, or questions..."
                    className="mt-2 w-full resize-y rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm leading-relaxed text-navy-900 transition focus:border-amber-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                  />
                </div>

                <div className="mt-6">
                  <button
                    type="button"
                    disabled={
                      status === 'sending' ||
                      name.trim() === '' ||
                      email.trim() === '' ||
                      message.trim() === ''
                    }
                    onClick={() => void sendEnquiry()}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-amber-700 px-6 py-3.5 text-sm font-extrabold tracking-wide text-white shadow-md shadow-amber-700/20 transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none"
                  >
                    {status === 'sending' ? 'Sending…' : 'Send enquiry'}
                  </button>
                  {status === 'success' && (
                    <p
                      role="status"
                      className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800"
                    >
                      Your enquiry was received. SamTeck Digital will be in touch.
                    </p>
                  )}
                  {status === 'error' && (
                    <p
                      role="alert"
                      className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700"
                    >
                      {errorText}
                    </p>
                  )}
                </div>

                <div className="mt-6 border-t border-slate-100 pt-5">
                  <p className="text-center text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Or reach us immediately
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    {mailReady ? (
                      <a
                        href={buildMailtoLink(subject, body)}
                        className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-navy-900 px-6 py-3.5 text-sm font-bold text-white transition-colors hover:bg-navy-800"
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          width="18"
                          height="18"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <rect x="2" y="4" width="20" height="16" rx="2" />
                          <path d="m2 7 10 6 10-6" />
                        </svg>
                        Send by email
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled
                        className="inline-flex cursor-not-allowed items-center justify-center gap-2 whitespace-nowrap rounded-full bg-slate-200 px-6 py-3.5 text-sm font-bold text-slate-500"
                      >
                        Send by email
                      </button>
                    )}

                    {whatsappReady ? (
                      <a
                        href={buildWhatsAppLink(body)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-emerald-700 px-6 py-3.5 text-sm font-bold text-white transition-colors hover:bg-emerald-800"
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          width="18"
                          height="18"
                          fill="currentColor"
                        >
                          <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.2c-.2.7-1.3 1.3-1.9 1.4-.5.1-1.1.1-1.8-.1-.4-.1-1-.3-1.7-.6-3-1.3-4.9-4.3-5-4.5-.2-.2-1.2-1.6-1.2-3s.7-2.1 1-2.4c.2-.3.5-.4.7-.4h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.4 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.2.4-.2.6-.1l2 1c.2.1.4.2.4.3.1.1.1.6-.1 1.1Z" />
                        </svg>
                        Chat on WhatsApp
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled
                        className="inline-flex cursor-not-allowed items-center justify-center gap-2 whitespace-nowrap rounded-full bg-slate-200 px-6 py-3.5 text-sm font-bold text-slate-500"
                      >
                        Chat on WhatsApp
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </form>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
