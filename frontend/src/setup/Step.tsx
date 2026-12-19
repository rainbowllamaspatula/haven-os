/** One step of keyHelp.ts, with what it says on the page in **bold**. */
export const Step = ({ says }: { says: string }) => <>{says.split('**').map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}</>;
