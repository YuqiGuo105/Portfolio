import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import AdminLayout from "../../src/components/admin/AdminLayout";
import { PageHeader, adminStyles as ui } from "../../src/components/admin/AdminUI";
import ReferralInbox from "../../src/components/admin/ReferralInbox";
import { adminApi } from "../../src/lib/adminApi";

export default function ReferralsPage() {
  const [state, setState] = useState({ loading: true, reload: null });
  const api = useMemo(() => adminApi.referrals, []);
  return (
    <AdminLayout>
      <div className={ui.page}>
        <PageHeader
          title="Referral requests"
          subtitle="Public referral requests are closed. You can review previously submitted requests here."
          actions={(
            <button className={ui.buttonSecondary} onClick={() => state.reload?.()} disabled={state.loading}>
              <RefreshCw size={16} aria-hidden="true" /> Refresh
            </button>
          )}
        />
        <ReferralInbox api={api} onState={setState} />
      </div>
    </AdminLayout>
  );
}
