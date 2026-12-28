/**
 * Disappearing-message timers being changed right now, by conversation. A
 * message written straight after a timer was chosen must carry it, yet the
 * conversation shows the new timer only once it was sent and read back.
 */
const changing = new Map<string, { seconds: number | undefined; done: Promise<unknown> }>()

/** Runs `work`, which sets the conversation's timer to `seconds` and reloads. */
export async function changeTimer(conversationKey: string, seconds: number | undefined, work: () => Promise<unknown>): Promise<void> {
  const change = { seconds, done: work() }
  changing.set(conversationKey, change)
  try {
    await change.done
  } finally {
    if (changing.get(conversationKey) === change) changing.delete(conversationKey)
  }
}

/**
 * The timer a change under way is setting, once it is set; null when none
 * is. Throws when the change fails: the message is then not sent, rather
 * than sent to stay.
 */
export async function timerBeingSet(conversationKey: string): Promise<{ seconds: number | undefined } | null> {
  const change = changing.get(conversationKey)
  if (!change) return null
  await change.done
  return { seconds: change.seconds }
}
