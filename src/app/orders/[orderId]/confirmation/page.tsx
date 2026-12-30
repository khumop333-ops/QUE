import { ConfirmationView } from '@/components/confirmation-view';

export const dynamic = 'force-dynamic';

export default async function ConfirmationPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const { orderId } = await params;
  return <ConfirmationView orderId={orderId} />;
}
