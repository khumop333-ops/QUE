import { ConfirmationView } from '@/components/confirmation-view';

export const dynamic = 'force-dynamic';

export default async function CheckoutCancelledPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const { orderId } = await params;
  return <ConfirmationView orderId={orderId} returnState="cancelled" />;
}
