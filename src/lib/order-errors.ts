export class OrderDomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ReservationValidationError extends OrderDomainError {
  constructor(message = 'Invalid reservation payload') {
    super('INVALID_RESERVATION', message, 400);
  }
}

export class EventNotFoundError extends OrderDomainError {
  constructor() {
    super('EVENT_NOT_FOUND', 'Event not found', 404);
  }
}

export class EventUnavailableError extends OrderDomainError {
  constructor() {
    super(
      'EVENT_UNAVAILABLE',
      'This event is not currently accepting reservations',
      409,
    );
  }
}

export class TierNotFoundError extends OrderDomainError {
  constructor() {
    super(
      'TIER_NOT_FOUND',
      'One or more ticket tiers do not belong to this event',
      404,
    );
  }
}

export class InsufficientInventoryError extends OrderDomainError {
  constructor() {
    super(
      'INSUFFICIENT_INVENTORY',
      'A ticket tier is unavailable, outside its sales window, or has insufficient inventory',
      409,
    );
  }
}

export class MaxPerOrderError extends OrderDomainError {
  constructor() {
    super(
      'MAX_PER_ORDER_EXCEEDED',
      'The requested quantity exceeds a ticket tier limit',
      409,
    );
  }
}

export class IdempotencyConflictError extends OrderDomainError {
  constructor() {
    super(
      'IDEMPOTENCY_CONFLICT',
      'This idempotency key was already used for a different reservation',
      409,
    );
  }
}

export class OrderValueTooLargeError extends OrderDomainError {
  constructor() {
    super(
      'ORDER_VALUE_TOO_LARGE',
      'The order value exceeds the supported integer range',
      409,
    );
  }
}

export class InventoryIntegrityError extends OrderDomainError {
  constructor() {
    super(
      'INVENTORY_INTEGRITY_ERROR',
      'Inventory could not be reconciled safely; the transaction was rolled back',
      500,
    );
  }
}

export class OrderNumberGenerationError extends OrderDomainError {
  constructor() {
    super(
      'ORDER_NUMBER_GENERATION_FAILED',
      'Could not allocate a unique order number; please retry',
      500,
    );
  }
}

export class PaymentDomainError extends OrderDomainError {}

export class PaymentNotFoundError extends PaymentDomainError {
  constructor() {
    super('PAYMENT_ORDER_NOT_FOUND', 'Order not found', 404);
  }
}

export class PaymentAuthorizationError extends PaymentDomainError {
  constructor() {
    super(
      'PAYMENT_AUTHORIZATION_FAILED',
      'The reservation key does not authorize this order',
      403,
    );
  }
}

export class CheckoutStateError extends PaymentDomainError {
  constructor(code = 'CHECKOUT_NOT_READY', message = 'Checkout is not ready') {
    super(code, message, 409);
  }
}

export class CheckoutExpiredError extends PaymentDomainError {
  constructor() {
    super(
      'CHECKOUT_EXPIRED',
      'This reservation or checkout has expired',
      410,
    );
  }
}

export class PaymentIntegrityError extends PaymentDomainError {
  constructor() {
    super(
      'PAYMENT_INTEGRITY_ERROR',
      'Payment reconciliation could not be completed safely',
      500,
    );
  }
}
