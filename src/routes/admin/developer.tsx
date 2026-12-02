import { createFileRoute, Navigate } from "@tanstack/react-router";

/**
 * /admin/developer — the developer's sign-in link. The sign-in screen lives in
 * the /admin layout and shows the developer version for this address; once
 * signed in there is nothing to show here, so go to the dashboard.
 */
export const Route = createFileRoute("/admin/developer")({
  component: () => <Navigate to="/admin" replace />,
});
