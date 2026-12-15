import Link from 'next/link';

/** A link in the text of the signed-out pages. */
export function AuthLink(props: React.ComponentProps<typeof Link>) {
  return (
    <Link className="font-medium text-foreground underline-offset-4 hover:underline" {...props} />
  );
}
