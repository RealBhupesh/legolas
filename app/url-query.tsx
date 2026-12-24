"use client";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";

function Watch({ onChange }: { onChange: (query: string) => void }) {
  const query = useSearchParams().toString();
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    cb.current(query);
  }, [query]);
  return null;
}

/** Calls back with the page's query string on load and whenever a link changes it. The page around it stays static. */
export function UrlQuery(props: { onChange: (query: string) => void }) {
  return (
    <Suspense fallback={null}>
      <Watch {...props} />
    </Suspense>
  );
}
