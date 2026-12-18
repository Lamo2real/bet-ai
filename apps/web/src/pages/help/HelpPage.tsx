import { useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Disclosure } from '../../components/ui/Disclosure';
import { Button } from '../../components/ui/Button';
import { KIND_LABEL } from '../../whatsnew/releases';
import { formatDate } from '../../lib/format';
import { useWhatsNew } from '../../whatsnew/WhatsNewProvider';
import { ORCHARD_TITLE, settingsPath } from '../../components/settings/tree';
import { PageStack, Section } from '../../components/features/common/Page';
import {
  CompareIllustration,
  DecideIllustration,
  TrackIllustration,
  WatchIllustration,
} from '../../components/features/help/StepIllustrations';
import { EDGE_TOPICS } from '../../lib/edgeTopics';
import { GLOSSARY } from '../../lib/glossary';
import { AGE_NOTE, LOSS_LIMIT_ADVICE, SUPPORT_CONTACTS, SUPPORT_INTRO } from '../../lib/responsibleGambling';

const STEPS: { title: string; text: string; art: ReactNode }[] = [
  {
    title: 'We watch the lineups',
    text: 'About an hour before kick-off, teams announce who plays. We look for players in an unusual role, like a defender playing up front.',
    art: <WatchIllustration />,
  },
  {
    title: 'We compare the chances',
    text: 'We estimate how likely a bet is to win and compare it with the bookmaker\'s price. If our chance is clearly higher, it might be good value.',
    art: <CompareIllustration />,
  },
  {
    title: 'You decide',
    text: 'The pick shows up in Picks with the reasons and the risks. You press Accept bet or Don\'t bet. Nothing happens unless you say yes.',
    art: <DecideIllustration />,
  },
  {
    title: 'We check, place and track',
    text: 'Before placing, we check the price and your limits again. Right now every bet is a paper bet (practice). Then we track the result.',
    art: <TrackIllustration />,
  },
];

/** `anchor` marks an answer that a What's new entry can point at ("Show me"). */
const FAQ: { q: string; a: string; anchor?: string }[] = [
  {
    q: 'Can it bet on its own?',
    a: 'No. The AI can only suggest. A bet is only made when you press Accept bet and confirm. There is no automatic betting.',
  },
  {
    q: 'Is real money used?',
    a: 'Not right now. Every account starts in paper mode, which is practice with no real money. Real-money betting stays locked until a bookmaker connection is checked and you switch it on yourself.',
  },
  {
    q: 'Are the clubs and prices real?',
    a: 'While you see the Demo data label, no. The clubs, players, bookmakers and prices are made up so you can try the app safely.',
  },
  {
    q: 'What does confidence mean? Is 90 a 90% chance to win?',
    a: 'No. Confidence (1 to 100) says how much we trust our own numbers, for example because the lineup is official and the data is fresh. The chance of winning is shown separately as "Chance it wins".',
  },
  {
    q: 'Why did a pick disappear?',
    a: 'Picks expire after a short time, because prices and lineups change. A pick can also be withdrawn when something important changes, like the lineup.',
  },
  {
    q: 'What happens if the price changes after I press Accept bet?',
    a: 'We check again before placing. If the price moved more than your limit allows, nothing is placed and we show you the old and new price so you can decide again.',
  },
  {
    q: 'What does "Not sure yet" mean on a bet?',
    a: 'Sometimes the connection drops while a bet is being sent. Then we do not know yet if it went through. We check first, and you cannot place it again until we know. This stops a bet from being placed twice.',
  },
  {
    q: 'Can I use Edgeline as an app on my computer?',
    anchor: 'desktop-app',
    a: 'Yes. Open Get the app (next to Sign out in the menu, or under More on a phone). It shows the download for your computer: a DMG for a Mac, an installer for Windows, or an AppImage or .deb for Linux. You can also install it from your browser: in Chrome or Edge, press the install button at the right of the address bar; in Safari on a Mac, choose File, then Add to Dock. On an iPhone or iPad, choose Share, then Add to Home Screen. It then opens in its own window with the Edgeline icon. It still needs an internet connection and shows the same prices as the website.',
  },
  {
    q: 'How do I stop all betting right away?',
    a: `Press Stop betting in the menu (under More on a phone, under System on a tablet or computer). It opens the Stop betting switch: turn it on there. You can also find it in ${settingsPath(ORCHARD_TITLE.money, 'Emergency stop')}. While it is on, nothing can be placed, not even if you press Accept bet.`,
  },
];

export default function HelpPage() {
  const glossary = Object.values(GLOSSARY).sort((a, b) => a.term.localeCompare(b.term));
  const { hash } = useLocation();

  // Links such as /help#edge open the page at that section.
  useEffect(() => {
    if (!hash) return;
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash]);

  const { releases, openHistory } = useWhatsNew();
  const latest = releases[0];

  return (
    <PageStack>
      <Section id="how" title="How Edgeline works in 4 steps">
        <ol className="help-steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <LiquidGlass variant="card" className="help-step">
                <div className="help-step__art">{s.art}</div>
                <h3 className="help-step__title">
                  <span className="help-step__num">{i + 1}</span> {s.title}
                </h3>
                <p className="help-step__text">{s.text}</p>
              </LiquidGlass>
            </li>
          ))}
        </ol>
      </Section>

      <Section
        id="edge"
        title="How betting edge works"
        description="Why a good price matters more than picking winners. Plain words, not financial advice: no bet is ever sure to win."
      >
        <LiquidGlass variant="card" className="f-panel help-faq help-edge">
          {EDGE_TOPICS.map((t, i) => (
            <Disclosure key={t.q} summary={t.q} defaultOpen={i === 0}>
              {t.a.map((para) => (
                <p key={para}>{para}</p>
              ))}
            </Disclosure>
          ))}
        </LiquidGlass>
      </Section>

      <Section id="faq" title="Questions people ask">
        <LiquidGlass variant="card" className="f-panel help-faq">
          {FAQ.map((f, i) => (
            <div key={f.q} data-whatsnew={f.anchor}>
              <Disclosure summary={f.q} defaultOpen={i === 0}>
                <p>{f.a}</p>
              </Disclosure>
            </div>
          ))}
        </LiquidGlass>
      </Section>

      <Section id="safety" title="Staying safe">
        <LiquidGlass variant="card" className="f-panel">
          <ul className="help-safety">
            <li>Only bet money you can afford to lose. Any single bet can lose, even with high confidence.</li>
            <li>Set limits in {settingsPath(ORCHARD_TITLE.money, 'Limits')}: the biggest bet, the most money in open bets, and the most you can lose in a day.</li>
            <li>Stop betting blocks every new bet straight away. Use it whenever you want a break.</li>
            <li>Expected return is an average over many bets. It is an estimate, not a promise.</li>
            <li>
              {AGE_NOTE} {LOSS_LIMIT_ADVICE}
            </li>
            <li>
              If betting stops being fun, take a break and talk to someone you trust. {SUPPORT_INTRO}{' '}
              {SUPPORT_CONTACTS.map((c, i) => (
                <span key={c.region} className="rg-note__contact">
                  {c.region}:{' '}
                  <a href={`tel:${c.tel}`} className="rg-note__link">
                    {c.label}
                  </a>
                  {i < SUPPORT_CONTACTS.length - 1 ? '. ' : '.'}
                </span>
              ))}{' '}
              Support services in your own country can help too.
            </li>
          </ul>
        </LiquidGlass>
      </Section>

      <Section id="words" title="Words explained" description="The betting words used in the app, in plain language.">
        <LiquidGlass variant="card" className="f-panel">
          <dl className="help-glossary">
            {glossary.map((g) => (
              <div key={g.term}>
                <dt>{g.term}</dt>
                <dd className="help-glossary__short">{g.short}</dd>
                <dd className="help-glossary__long">{g.long}</dd>
              </div>
            ))}
          </dl>
        </LiquidGlass>
      </Section>

      {latest ? (
        <Section
          id="whatsnew"
          title="What's new"
          description="After every update we tell you what changed. You can read it again here at any time."
        >
          <div className="help-whatsnew-anchor" data-whatsnew="whatsnew">
            <LiquidGlass variant="card" className="f-panel help-whatsnew">
              <p className="help-whatsnew__latest">
                <time dateTime={latest.date}>{formatDate(latest.date)}</time> {latest.title}
              </p>
              <ul className="help-whatsnew__list">
                {latest.changes.map((c) => (
                  <li key={c.id}>
                    <span className="wn-kind" data-kind={c.kind}>
                      {KIND_LABEL[c.kind]}
                    </span>{' '}
                    {c.title}
                  </li>
                ))}
              </ul>
              <Button variant="secondary" onClick={openHistory}>
                See everything that changed
              </Button>
            </LiquidGlass>
          </div>
        </Section>
      ) : null}
    </PageStack>
  );
}
