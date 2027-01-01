import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { RefreshCw } from "./icons/index.js";
import type {
  AccountUsage,
  DailyActivity,
  LocalActivity,
  PlanUsage,
  ProviderId,
  ProviderUsage,
  ProviderUsageUpdate,
  UsageSpend,
  UsageWindow,
} from "@klein-kit/core";
import { Facts } from "./facts.js";
import { Button, IconButton } from "./controls.js";
import { openAccounts } from "./open-accounts.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { compact } from "./composer-extras.js";
import { useMinuteClock } from "./hooks.js";
import { PROVIDER_LABELS } from "./state.js";

/** The period the page reads from the logs, today included; main reads the same 30 days. */
const DAYS = 30;

/** The agents in the order Klein lists them everywhere, so cards never trade places as answers come in. */
const PROVIDERS = Object.keys(PROVIDER_LABELS) as ProviderId[];

/**
 * A provider as far as it's been read. A piece still loading is undefined;
 * `activity: null` means its logs were read and hold nothing.
 */
interface ProviderState {
  accounts?: AccountUsage[];
  provider: ProviderId;
  installed?: boolean;
  plan?: PlanUsage;
  activity?: LocalActivity | null;
}

type UsageState = Partial<Record<ProviderId, ProviderState>>;

/**
 * The last answer, so the section reopens on it at once while a fresh one
 * loads. Kept for the window's life only: the numbers are old within the hour.
 */
let lastUsage: UsageState = {};
let lastFetchedAt: number | undefined;

function merge(state: UsageState, update: ProviderUsageUpdate): UsageState {
  const current = state[update.provider] ?? { provider: update.provider };
  return { ...state, [update.provider]: { ...current, ...update } };
}

function fromResult(result: ProviderUsage[]): UsageState {
  const state: UsageState = {};
  for (const entry of result) {
    state[entry.provider] = { provider: entry.provider, installed: entry.installed, ...(entry.accounts ? { accounts: entry.accounts } : {}), plan: entry.plan, activity: entry.activity ?? null };
  }
  return state;
}

/** Tokens the short way, on to billions: a month of cache reads easily gets there. */
function tokens(value: number): string {
  if (value < 999_950_000) return compact(Math.round(value));
  return `${String(Number((value / 1e9).toFixed(1)))}B`;
}

function money(value: number, currency = "USD"): string {
  if (currency === "credits") return `${String(Number(value.toFixed(2)))} credits`;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: value > 0 && value < 1 ? 3 : 2 }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function resetIn(at: number | undefined, now: number): string | undefined {
  if (at === undefined) return undefined;
  const minutes = Math.round((at - now) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 0) return undefined;
  if (minutes < 60) return `resets in ${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `resets in ${hours}h`;
  return `resets ${new Date(at).toLocaleDateString([], { month: "short", day: "numeric" })}`;
}

function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes}m ago`;
  return `Updated ${new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

/** The same scale as the composer's meter: amber past 70%, rose past 90%. */
function level(percent: number): "low" | "mid" | "high" {
  return percent > 90 ? "high" : percent > 70 ? "mid" : "low";
}

const dayTotal = (day: DailyActivity) => day.input + day.output + day.cacheRead + day.cacheWrite;

function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The period's days, oldest first, as main keys them. */
function periodDays(now: number): string[] {
  const days: string[] = [];
  const date = new Date(now);
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - (DAYS - 1));
  for (let index = 0; index < DAYS; index++) {
    days.push(localDay(date));
    date.setDate(date.getDate() + 1);
  }
  return days;
}

function dayLabel(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year ?? 0, (month ?? 1) - 1, date ?? 1).toLocaleDateString([], { month: "short", day: "numeric" });
}

function Meter({ label, value, percent, detail }: { label: string; value: string; percent?: number; detail?: string }) {
  return (
    <div className="usage-meter">
      <div className="usage-meter-label">
        <span>{label}</span>
        <span className="usage-meter-value">
          {value}
          {detail !== undefined && <span className="usage-meter-detail"><Facts text={` · ${detail}`} /></span>}
        </span>
      </div>
      {percent !== undefined && (
        <div
          aria-label={label}
          aria-valuetext={detail ? `${value}, ${detail}` : value}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={Math.round(Math.min(100, Math.max(0, percent)))}
          className="usage-bar"
          data-level={level(percent)}
          role="meter"
        >
          <div style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
        </div>
      )}
    </div>
  );
}

function WindowMeter({ window: limit, now }: { window: UsageWindow; now: number }) {
  const reset = resetIn(limit.resetsAt, now);
  return (
    <Meter
      label={limit.label}
      percent={limit.usedPercent}
      value={`${Math.round(limit.usedPercent)}%`}
      {...(reset !== undefined ? { detail: reset } : {})}
    />
  );
}

function SpendMeter({ spend }: { spend: UsageSpend }) {
  const currency = spend.currency ?? "USD";
  if (spend.balance === true || spend.limit === undefined || spend.limit <= 0) {
    return <Meter label={spend.label} value={money(spend.used, currency)} />;
  }
  return (
    <Meter
      label={spend.label}
      percent={(spend.used / spend.limit) * 100}
      value={`${money(spend.used, currency)} of ${money(spend.limit, currency)}`}
    />
  );
}

const PLAN_NOTES: Partial<Record<PlanUsage["state"], string>> = {
  "signed-out": "Signed out",
  error: "Couldn't read the plan",
};

/** A day per bar; the hovered one says what it was. */
function ActivityChart({ activity, now }: { activity: LocalActivity; now: number }) {
  const days = useMemo(() => periodDays(now), [now]);
  const byDay = useMemo(() => new Map(activity.days.map((day) => [day.day, day])), [activity]);
  const max = Math.max(1, ...activity.days.map(dayTotal));
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover !== null ? days[hover] : undefined;
  const shownDay = shown !== undefined ? byDay.get(shown) : undefined;
  const id = useId();
  return (
    <div className="usage-chart-wrap">
      <div
        aria-describedby={`${id}-axis`}
        aria-label={`Tokens per day over the last ${DAYS} days`}
        className="usage-chart"
        onPointerLeave={() => setHover(null)}
        role="img"
      >
        {days.map((day, index) => {
          const entry = byDay.get(day);
          const total = entry !== undefined ? dayTotal(entry) : 0;
          return (
            <div
              className="usage-chart-column"
              data-active={hover === index ? "true" : "false"}
              key={day}
              onPointerEnter={() => setHover(index)}
            >
              <div
                className="usage-chart-bar"
                data-empty={total === 0 ? "true" : "false"}
                style={{ height: total === 0 ? undefined : `max(3px, ${(total / max) * 100}%)` }}
              />
            </div>
          );
        })}
        {shown !== undefined && hover !== null && (
          <div
            className="usage-chart-tip"
            // Kept inside the chart at either end.
            style={{ left: `clamp(70px, ${((hover + 0.5) / DAYS) * 100}%, calc(100% - 70px))` }}
          >
            <strong>{shown === days[days.length - 1] ? "Today" : dayLabel(shown)}</strong>
            {shownDay !== undefined ? (
              <>
                <span>{tokens(dayTotal(shownDay))} tokens</span>
                <span className="usage-chart-tip-muted">{tokens(shownDay.output)} out</span>
                {shownDay.costUSD !== undefined && shownDay.costUSD > 0 && <span>{money(shownDay.costUSD)}</span>}
              </>
            ) : (
              <span className="usage-chart-tip-muted">No use</span>
            )}
          </div>
        )}
      </div>
      <div className="usage-chart-axis" id={`${id}-axis`}>
        <span>{dayLabel(days[0] ?? "")}</span>
        <span>Today</span>
      </div>
      <details className="usage-daily">
        <summary>Daily token counts</summary>
        <div role="region" tabIndex={0} aria-label="Daily usage">
          <table aria-label={`Last ${DAYS} days on this computer`}>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Input</th>
                <th scope="col">Output</th>
                <th scope="col">Cache read</th>
                <th scope="col">Cache write</th>
                <th scope="col">Total</th>
                {activity.hasCost && <th scope="col">Cost</th>}
              </tr>
            </thead>
            <tbody>
              {days.slice().reverse().map((day) => {
                const entry = byDay.get(day);
                return (
                  <tr key={day}>
                    <th scope="row">{dayLabel(day)}</th>
                    <td>{(entry?.input ?? 0).toLocaleString()}</td>
                    <td>{(entry?.output ?? 0).toLocaleString()}</td>
                    <td>{(entry?.cacheRead ?? 0).toLocaleString()}</td>
                    <td>{(entry?.cacheWrite ?? 0).toLocaleString()}</td>
                    <td>{(entry ? dayTotal(entry) : 0).toLocaleString()}</td>
                    {activity.hasCost && <td>{money(entry?.costUSD ?? 0)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function Activity({ activity, now }: { activity: LocalActivity; now: number }) {
  const sum = (pick: (day: DailyActivity) => number) => activity.days.reduce((total, day) => total + pick(day), 0);
  const total = sum(dayTotal);
  const cost = activity.hasCost ? sum((day) => day.costUSD ?? 0) : undefined;
  const parts: Array<[string, number]> = [
    ["Input", sum((day) => day.input)],
    ["Output", sum((day) => day.output)],
    ["Cache read", sum((day) => day.cacheRead)],
    ["Cache write", sum((day) => day.cacheWrite)],
  ];
  return (
    <div className="usage-activity">
      <div className="usage-activity-head">
        <span>Last {DAYS} days on this computer</span>
        <span className="usage-meter-value">
          {tokens(total)} tokens
          <span className="usage-meter-detail">
            <Facts text=" · " />
            {activity.sessions === 1 ? "1 session" : `${activity.sessions} sessions`}
            {cost !== undefined && cost > 0 && <Facts text={` · ${money(cost)}`} />}
          </span>
        </span>
      </div>
      <ActivityChart activity={activity} now={now} />
      <dl className="usage-breakdown">
        {parts
          .filter(([, value]) => value > 0)
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{tokens(value)}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

function SkeletonLines({ widths }: { widths: string[] }) {
  return (
    <div aria-hidden="true" className="usage-skeleton">
      {widths.map((width, index) => (
        <span className="usage-skeleton-line" key={index} style={{ width }} />
      ))}
    </div>
  );
}

function ProviderCard({ state, now }: { state: ProviderState; now: number }) {
  const { plan, activity } = state;
  const label = PROVIDER_LABELS[state.provider];
  const note = plan !== undefined ? PLAN_NOTES[plan.state] : undefined;
  const meters = plan !== undefined && plan.windows.length + plan.spend.length > 0;
  // Without meters or a chart, what there is to say shares one section.
  const notes = [
    ...(plan !== undefined && !meters && plan.message !== undefined ? [plan.message] : []),
    ...(activity === null && state.installed === true
      ? [state.provider === "cursor" ? "Cursor Agent keeps no token counts on this computer." : `No ${label} sessions in the last ${DAYS} days.`]
      : []),
  ];
  return (
    <section aria-busy={plan === undefined || activity === undefined} aria-label={label} className="usage-card">
      <header className="usage-card-head">
        <BrandIcon brand={PROVIDER_BRANDS[state.provider]} size={16} />
        <h2>{label}</h2>
        {plan?.plan !== undefined && <span className="usage-plan">{plan.plan}</span>}
        {note !== undefined && (
          <span className="usage-state" data-state={plan?.state}>
            {note}
          </span>
        )}
      </header>
      {state.accounts && state.accounts.length > 1 && <div className="usage-card-section">
        <strong className="usage-note">Default account</strong>
      </div>}
      {plan === undefined && state.installed !== false && (
        <div className="usage-card-section">
          <SkeletonLines widths={["100%", "100%"]} />
        </div>
      )}
      {meters && (
        <div className="usage-card-section">
          {plan.windows.map((window) => (
            <WindowMeter key={window.id} now={now} window={window} />
          ))}
          {plan.spend.map((spend) => (
            <SpendMeter key={spend.label} spend={spend} />
          ))}
          {plan.message !== undefined && <p className="usage-note">{plan.message}</p>}
        </div>
      )}
      {notes.length > 0 && (
        <div className="usage-card-section usage-notes">
          {notes.map((text) => (
            <p className="usage-note" key={text}>
              {text}
            </p>
          ))}
        </div>
      )}
      {state.accounts?.filter((entry) => entry.account.id !== "default").map(({ account, plan: accountPlan }) => (
        <div className="usage-card-section" role="group" key={account.id} aria-label={`${label}: ${account.name}`}>
          <div className="usage-account-head"><strong>{account.name}</strong><span className="usage-meter-detail">{accountPlan.plan}{!account.enabled ? <Facts text=" · Disabled" /> : ""}</span></div>
          {accountPlan.windows.map((window) => <WindowMeter key={window.id} now={now} window={window} />)}
          {accountPlan.spend.map((spend) => <SpendMeter key={spend.label} spend={spend} />)}
          {PLAN_NOTES[accountPlan.state] && <p className="usage-note">{PLAN_NOTES[accountPlan.state]}</p>}
          {accountPlan.message && <p className="usage-note">{accountPlan.message}</p>}
        </div>
      ))}
      {activity === undefined && (
        <div className="usage-card-section">
          <div className="usage-activity-head">
            <span>Last {DAYS} days on this computer</span>
            <span className="usage-meter-detail">Reading logs…</span>
          </div>
          <div aria-hidden="true" className="usage-chart-placeholder" />
        </div>
      )}
      {activity !== undefined && activity !== null && (
        <div className="usage-card-section">
          <Activity activity={activity} now={now} />
        </div>
      )}
    </section>
  );
}

/**
 * Settings → Usage: every agent's plan limits as its provider reports them
 * now, and this computer's last 30 days of tokens from each agent's own
 * logs. Each piece shows the moment it's read: plans come back in well
 * under a second, a month of logs takes a few.
 */
export function UsageSection() {
  const now = useMinuteClock();
  const [usage, setUsage] = useState<UsageState>(lastUsage);
  const [fetchedAt, setFetchedAt] = useState(lastFetchedAt);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      window.klein.onUsageUpdate((update) =>
        setUsage((current) => {
          lastUsage = merge(current, update);
          return lastUsage;
        }),
      ),
    [],
  );

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    window.klein
      .fetchUsage()
      .then(
        (result) => {
          // The whole answer, for whatever this page missed by joining a fetch already out.
          lastUsage = fromResult(result);
          lastFetchedAt = Date.now();
          setUsage(lastUsage);
          setFetchedAt(lastFetchedAt);
        },
        (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
      )
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  // Agents not installed and never used go to a line at the end; the rest
  // show at once, as far as they've been read.
  const states = PROVIDERS.map((provider) => usage[provider] ?? { provider });
  const missing = states.filter((state) => state.installed === false && state.activity === null);
  const shown = states.filter((state) => !missing.includes(state));

  return (
    <section className="settings-section usage-section">
      <div className="usage-toolbar">
        <p className="settings-blurb">Provider limits and local token counts. <Button variant="link" onClick={() => openAccounts()}>Manage accounts</Button></p>
        <span aria-live="polite" className="usage-updated">
          {loading ? "Checking…" : fetchedAt !== undefined ? ago(fetchedAt, Math.max(now, fetchedAt)) : ""}
        </span>
        <IconButton aria-label="Refresh usage" disabled={loading} onClick={load} title="Refresh">
          <RefreshCw className={loading ? "spin" : undefined} size={14} />
        </IconButton>
      </div>
      {error !== null && <p className="usage-error" role="alert">Couldn’t read usage. {error}</p>}
      {shown.length === 0 ? (
        <p className="usage-note">No coding agents found on this computer.</p>
      ) : (
        shown.map((state) => <ProviderCard key={state.provider} now={now} state={state} />)
      )}
      {missing.length > 0 && (
        <p className="usage-note usage-missing">
          Not installed: {missing.map((state) => PROVIDER_LABELS[state.provider]).join(", ")}.
        </p>
      )}
    </section>
  );
}
