// The browser build shows prompts in the Events tab only.
export async function initNotifications(_onAnswer: (eventId: string, fell: boolean) => void) {}
export async function askDidYouFall(_eventId: string, _at: number) {}
export async function dismissPrompt(_eventId: string) {}
