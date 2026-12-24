/**
 * Signing in to a provider from the chat (docs/provider-sign-in-design.md).
 * The provider's own program does it: it opens the browser and keeps the
 * credentials. This page only asks it to begin, waits, and shows its reason
 * when it fails.
 */
import { Button } from "@rightplace/ui";
import type { AgentSession, AuthMethod, SessionState } from "./acp/session.js";
import { Spinner } from "./Spinner.js";
import type { ChatQueue } from "./acp/queue.js";

/** The methods one click can start: not a terminal program, and not one that waits for a typed key. */
export function clickable(methods: AuthMethod[]): AuthMethod[] {
  return methods.filter((m) => m.type !== "terminal" && !/api[-_ ]?key/i.test(m.id) && !m._meta?.["api-key"] && !m._meta?.gateway);
}

/** "Grok" is a name, "Log in with browser" already says what the button does. */
export function signInLabel(name: string): string {
  return /^(sign|log)[ -]?in\b|^continue\b|\blogin$/i.test(name) ? name : `Sign in with ${name}`;
}

export function SignIn({ session, state, queue, onError }: {
  session: AgentSession; state: SessionState; queue?: ChatQueue; onError: (cause: unknown) => void;
}) {
  const { name } = session.agent;
  const methods = clickable(state.authMethods);
  const again = () => void session.startAgain().catch(onError);
  const signIn = async (methodId: string) => {
    if (!(await session.authenticate(methodId))) return;
    // A message written before the sign-in was only waiting for it.
    if (queue?.view.paused === "signin") await queue.resume().catch(onError);
  };
  if (state.signingIn) {
    return (
      <div className="comp-agent-chat-sign-in comp-agent-chat-sign-in--waiting flex min-w-0 max-w-full flex-wrap items-center gap-2" role="status">
        <Spinner size={14} />
        <span className="min-w-0 wrap-anywhere">Finish signing in to {name} in your browser.</span>
        <Button size="sm" variant="outline" className="comp-agent-chat-sign-in__cancel" onClick={again}>Cancel</Button>
      </div>
    );
  }
  return (
    <div className="comp-agent-chat-sign-in flex min-w-0 max-w-full flex-col gap-2">
      <p className="comp-agent-chat-sign-in__text wrap-anywhere">
        {methods.length ? `${name} needs you to sign in.` : `${name} needs you to sign in. Do it in ${name}'s own program in a terminal, then try again.`}
      </p>
      {state.signInError && <p className="comp-agent-chat-sign-in__error whitespace-pre-wrap wrap-anywhere text-destructive" role="alert">{state.signInError}</p>}
      <div className="comp-agent-chat-sign-in__methods flex flex-wrap gap-2">
        {methods.map((m, i) => (
          <Button key={m.id} size="sm" variant={i === 0 ? "default" : "outline"} title={m.description ?? undefined}
            className="comp-agent-chat-sign-in__method h-auto min-h-8 max-w-full whitespace-normal wrap-anywhere py-1.5 text-left"
            onClick={() => void signIn(m.id)}>{signInLabel(m.name)}</Button>
        ))}
        <Button size="sm" variant="outline" className="comp-agent-chat-sign-in__again" title="For when you signed in somewhere else" onClick={again}>Try again</Button>
      </div>
    </div>
  );
}
