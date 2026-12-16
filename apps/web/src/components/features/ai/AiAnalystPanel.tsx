/**
 * "Ask the AI" on a pick (ADR 0020). Shows what the AI read in the pick's own data (FACT) apart
 * from what it concludes (INFERENCE), always with "AI written, can be wrong, not financial advice".
 * It writes words only: there is no way from here to accept, reject or change a bet.
 */
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Bot, MessageCircleQuestion } from 'lucide-react';
import { ApiClientError, errorMessage } from '../../../api/client';
import { QUESTION_MAX, stillWriting, useAiUsage, useAnalyses, useAnalysis, useAskAi, type Analysis } from '../../../api/ai';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { Button } from '../../ui/Button';
import { StatusChip } from '../../ui/StatusChip';
import { Section } from '../common/Page';
import { aiModelName } from '../../../lib/aiModels';
import './ai.css';

export const AI_DISCLAIMER = 'AI written, can be wrong, not financial advice.';
export const AI_SETTING_LINK = '/settings/picks/ai#leaf-picks-aiModel';

export function AiAnalystPanel({ recId }: { recId: string }) {
  const usage = useAiUsage();
  const history = useAnalyses(recId);
  const ask = useAskAi(recId);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState<ApiClientError | Error | null>(null);
  const questionId = useId();

  const latest = currentId ?? history.data?.[0]?.id ?? null;
  const initial = history.data?.find((a) => a.id === latest) ?? (ask.data?.id === latest ? ask.data : undefined);
  const current = useAnalysis(recId, latest, initial);
  const shown = current.data ?? initial;

  const u = usage.data;
  const off = u !== undefined && !u.enabled;
  const noModel = u !== undefined && u.enabled && !u.modelId;
  const left = u ? Math.max(0, u.dailyLimit - u.usedToday) : null;
  const writing = shown ? stillWriting(shown) : false;

  const send = (kind: 'READ' | 'QUESTION', q?: string) => {
    setError(null);
    ask.mutate(kind === 'QUESTION' ? { kind, question: q } : { kind }, {
      onSuccess: (a) => {
        setCurrentId(a.id);
        if (kind === 'QUESTION') setQuestion('');
      },
      onError: (err) => setError(err instanceof Error ? err : new Error(errorMessage(err))),
    });
  };

  const submitQuestion = (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q) {
      setError(new Error('Type a question first.'));
      return;
    }
    send('QUESTION', q);
  };

  return (
    <Section
      id="ai-analyst"
      title="Ask the AI"
      description="An AI model explains this pick in plain words. It only sees the pick, never your money or your account, and it cannot place a bet."
    >
      <LiquidGlass variant="card" className="f-panel ai-panel" data-whatsnew="ai-analyst">
        <p className="ai-panel__disclaimer">
          <Bot aria-hidden="true" /> {AI_DISCLAIMER}
        </p>

        {off ? (
          <p className="muted">The AI analyst is switched off on this server.</p>
        ) : noModel ? (
          <p>
            You have not chosen an AI model yet. <Link to={AI_SETTING_LINK}>Choose one in Settings</Link>, then come back.
          </p>
        ) : (
          <>
            <div className="ai-panel__row">
              <Button
                variant="primary"
                icon={<Bot aria-hidden="true" />}
                loading={ask.isPending && ask.variables?.kind === 'READ'}
                loadingLabel="Asking"
                disabled={ask.isPending || writing || left === 0}
                onClick={() => send('READ')}
              >
                Ask the AI for a read
              </Button>
              {u ? (
                <span className="muted ai-panel__left">
                  {u.modelId ? `${aiModelName(u.modelId)}. ` : ''}
                  {left === 0 ? 'No questions left today.' : `${left} of ${u.dailyLimit} left today.`}
                </span>
              ) : null}
            </div>

            <form className="ai-panel__ask" onSubmit={submitQuestion} noValidate>
              <label htmlFor={questionId} className="field__label">
                Or ask a question about this pick
              </label>
              <p className="field__hint" id={`${questionId}-hint`}>
                Do not type personal details. Your question is sent to the AI provider.
              </p>
              <div className="ai-panel__row">
                <input
                  id={questionId}
                  className="ai-panel__input"
                  type="text"
                  maxLength={QUESTION_MAX}
                  autoComplete="off"
                  aria-describedby={`${questionId}-hint`}
                  placeholder="For example: what could make this pick lose?"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
                <Button
                  type="submit"
                  icon={<MessageCircleQuestion aria-hidden="true" />}
                  loading={ask.isPending && ask.variables?.kind === 'QUESTION'}
                  loadingLabel="Asking"
                  disabled={ask.isPending || writing || left === 0}
                >
                  Ask
                </Button>
              </div>
            </form>
          </>
        )}

        {error ? <AskError error={error} /> : null}
        {shown ? <AnswerView a={shown} /> : null}
      </LiquidGlass>
    </Section>
  );
}

function AskError({ error }: { error: Error }) {
  const code = error instanceof ApiClientError ? error.code : '';
  return (
    <p role="alert" className="ai-panel__error">
      {error.message}
      {code === 'AI_NO_MODEL' ? (
        <>
          {' '}
          <Link to={AI_SETTING_LINK}>Open the setting</Link>
        </>
      ) : null}
    </p>
  );
}

function AnswerView({ a }: { a: Analysis }) {
  const writing = stillWriting(a);
  const timedOut = a.status === 'PENDING' && !writing;
  return (
    <div className="ai-answer" aria-live="polite" aria-busy={writing || undefined}>
      <div className="ai-answer__head">
        {a.kind === 'QUESTION' ? <span className="ai-answer__kind">Your question</span> : <span className="ai-answer__kind">AI read</span>}
        {writing ? <StatusChip tone="expected" label="Writing" size="sm" /> : null}
        {a.status === 'DONE' ? <StatusChip tone="info" label={a.reused ? 'Recent read' : 'Done'} size="sm" /> : null}
        {a.status !== 'DONE' && !writing ? <StatusChip tone="warning" label="No answer" size="sm" /> : null}
      </div>

      {writing ? <p className="muted">The AI is writing. This usually takes 5 to 30 seconds.</p> : null}
      {timedOut ? <p className="muted">No answer came back in time. Try again in a moment.</p> : null}
      {a.message && !writing ? <p>{a.message}</p> : null}

      {a.status === 'DONE' ? (
        <>
          {a.facts.length > 0 ? (
            <div className="ai-answer__block">
              <h3 className="ai-answer__title">
                <span className="ai-tag ai-tag--fact">FACT</span> From this pick's data
              </h3>
              <ul className="ai-answer__list">
                {a.facts.map((f) => (
                  <li key={f.key}>
                    <span className="ai-answer__label">{f.label}:</span> {f.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {a.inferences.length > 0 ? (
            <div className="ai-answer__block">
              <h3 className="ai-answer__title">
                <span className="ai-tag ai-tag--inference">INFERENCE</span> What the AI concludes
              </h3>
              <ul className="ai-answer__list">
                {a.inferences.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {a.answer ? (
            <div className="ai-answer__block">
              <h3 className="ai-answer__title">
                <span className="ai-tag ai-tag--inference">INFERENCE</span> {a.kind === 'QUESTION' ? 'Answer' : 'In short'}
              </h3>
              <p>{a.answer}</p>
            </div>
          ) : null}
          {a.hidden > 0 ? <p className="muted">We hid {a.hidden} {a.hidden === 1 ? 'line' : 'lines'} that broke our rules (for example a promise of profit).</p> : null}
        </>
      ) : null}

      <p className="muted ai-answer__by">
        Answered by {a.servedBy ? aiModelName(a.servedBy) : a.modelName}. {a.disclaimer}
      </p>
    </div>
  );
}
