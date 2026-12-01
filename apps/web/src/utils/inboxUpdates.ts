import { ref } from 'vue'

export const inboxRevision = ref(0)

export function inboxChanged(): void {
  inboxRevision.value++
}
