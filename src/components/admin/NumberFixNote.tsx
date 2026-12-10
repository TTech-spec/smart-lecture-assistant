import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { numberFixLog, type NumberFix } from "@/lib/number-fix-server";

/** Students page: "Number fixed by student" lines, when the student corrected their own JAMB number. */
export function NumberFixNote({ matric }: { matric: string }) {
  const [list, setList] = useState<NumberFix[]>([]);
  useEffect(() => {
    let live = true;
    (async () => {
      const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
      const token = data.session?.access_token;
      if (!token) return;
      const r = await numberFixLog({ data: { accessToken: token, matric } }).catch(() => []);
      if (live) setList(r);
    })();
    return () => { live = false; };
  }, [matric]);
  if (!list.length) return null;
  return (
    <div className="sm:col-span-2 rounded-lg border bg-background p-3 text-xs" data-testid="number-fix-note">
      {list.map((f, i) => (
        <p key={i}>
          <strong>Number fixed by student</strong> ({f.by === "face" ? "face scan" : "same phone"}, {new Date(f.at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}):{" "}
          <span className="font-mono">{f.from}</span> → <span className="font-mono">{f.to}</span>
        </p>
      ))}
    </div>
  );
}
