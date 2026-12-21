import { Injectable } from '@nestjs/common';
import axios, { type AxiosInstance } from 'axios';
import { EbayAuthService } from './ebay-auth.service.js';

export type PostOrderAmount = { value: number; currency: string };
type When = { value?: string };
type Text = { content?: string };

export type EbayReturnSummary = {
  returnId: string;
  orderId?: string;
  buyerLoginName?: string;
  currentType?: string;
  state?: string;
  status?: string;
  creationInfo?: {
    item?: { itemId?: string; transactionId?: string; returnQuantity?: number };
    reason?: string;
    reasonType?: string;
    comments?: Text;
    creationDate?: When;
  };
  sellerTotalRefund?: {
    estimatedRefundAmount?: PostOrderAmount;
    actualRefundAmount?: PostOrderAmount;
  };
  sellerResponseDue?: { activityDue?: string; respondByDate?: When };
  buyerResponseDue?: { activityDue?: string; respondByDate?: When };
  sellerAvailableOptions?: Array<{ actionType: string }>;
};

export type EbayReturnDetail = {
  summary: EbayReturnSummary;
  detail?: {
    itemDetail?: {
      itemId?: string;
      itemTitle?: string;
      itemPicUrl?: string;
      returnQuantity?: number;
      itemPrice?: PostOrderAmount;
    };
    responseHistory?: Array<{
      author?: string;
      activity?: string;
      creationDate?: When;
      notes?: string;
    }>;
    refundInfo?: {
      estimatedRefundDetail?: {
        itemizedRefundDetails?: Array<{
          refundFeeType: string;
          estimatedAmount: PostOrderAmount;
          amountEditable?: boolean;
        }>;
      };
    };
    returnShipmentInfo?: {
      payee?: string;
      shipmentTracking?: {
        trackingNumber?: string;
        carrierName?: string;
        carrierUsed?: string;
        deliveryStatus?: string;
      };
    };
    files?: Array<{ fileId: string }>;
  };
};

export type EbayCancellation = {
  cancelId: string;
  legacyOrderId?: string;
  requestorType?: string;
  cancelReason?: string;
  cancelState?: string;
  cancelStatus?: string;
  sellerResponseDueDate?: When;
  requestRefundAmount?: PostOrderAmount;
  cancelRequestDate?: When;
  cancelCloseDate?: When;
  lineItems?: Array<{ itemId?: string; itemTitle?: string }>;
};

export type EbayInquirySummary = {
  inquiryId: number | string;
  itemId?: number | string;
  buyer?: string;
  inquiryStatusEnum?: string;
  claimAmount?: PostOrderAmount;
  respondByDate?: When;
  creationDate?: When;
};

export type EbayHistory = Array<{
  date?: When;
  action?: string;
  actor?: string;
  description?: string;
}>;

export type EbayInquiryDetail = {
  inquiryId: string;
  itemId?: string;
  buyer?: string;
  state?: string;
  status?: string;
  claimAmount?: PostOrderAmount;
  sellerMakeItRightByDate?: When;
  inquiryDetails?: { creationDate?: When };
  itemDetails?: { itemTitle?: string; itemPictureUrl?: string };
  inquiryHistoryDetails?: {
    history?: EbayHistory;
    shipmentTrackingDetails?: {
      trackingNumber?: string;
      carrier?: string;
      currentStatus?: string;
    };
  };
};

export type EbayCaseSummary = {
  caseId: number | string;
  itemId?: number | string;
  buyer?: string;
  caseStatusEnum?: string;
  claimAmount?: PostOrderAmount;
  respondByDate?: When;
  creationDate?: When;
};

export type EbayCaseDetail = {
  caseId: string;
  caseType?: string;
  itemId?: string;
  returnId?: string;
  buyer?: string;
  status?: string;
  sellerOutcome?: string;
  claimAmount?: PostOrderAmount;
  creationDate?: When;
  caseHistoryDetails?: { history?: EbayHistory };
};

export type EbayReturnFile = {
  fileId: string;
  resizedFileData?: string | null;
  secureUrl?: string | null;
  fileFormat?: string;
  submitter?: string;
};

export type CancelEligibility = {
  eligible: boolean;
  failureReason?: string[];
  eligibleCancelReason?: string[];
};

const PAGE = 200;

/**
 * Returns, cancellations, "item not received" requests and cases: eBay's
 * Post-Order API v2. Everything that talks to it is in this file on purpose.
 * eBay switches the cancellation, inquiry and case calls off on 2027-06-30 in
 * favour of its newer Cancellation and Order Inquiry APIs; the return calls
 * were not on that list on 2026-12-21.
 *
 * eBay checks that a return or request belongs to the store whose login is
 * used, so an id of another store is refused.
 */
@Injectable()
export class EbayPostOrderApiService {
  private readonly http: AxiosInstance;

  constructor(private readonly auth: EbayAuthService) {
    this.http = axios.create({
      baseURL: `${this.auth.getApiConfig().baseUrl}/post-order/v2`,
      timeout: 30_000,
    });
  }

  private async call<T>(
    storeId: string,
    marketplaceId: string,
    method: 'GET' | 'POST',
    url: string,
    data?: unknown,
    params?: Record<string, string | number>,
  ): Promise<T> {
    const token = await this.auth.getAccessToken(storeId);
    const response = await this.http.request<T>({
      method,
      url,
      data,
      params,
      headers: {
        Authorization: `IAF ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        // Motors orders are bought on, and belong to, the US site.
        'X-EBAY-C-MARKETPLACE-ID':
          marketplaceId === 'EBAY_MOTORS_US' ? 'EBAY_US' : marketplaceId,
      },
    });
    return response.data;
  }

  private range(prefix: string, since: Date) {
    return {
      [`${prefix}creation_date_range_from`]: since.toISOString(),
      [`${prefix}creation_date_range_to`]: new Date().toISOString(),
    };
  }

  // ─── Returns ───

  returns(storeId: string, marketplace: string, since: Date, state?: string) {
    return this.call<{
      members?: EbayReturnSummary[];
      total?: number;
      countSummary?: Array<{ type: string; count: number }>;
    }>(storeId, marketplace, 'GET', '/return/search', undefined, {
      ...this.range('', since),
      limit: PAGE,
      ...(state ? { return_state: state } : {}),
    });
  }

  getReturn(storeId: string, marketplace: string, id: string) {
    return this.call<EbayReturnDetail>(
      storeId,
      marketplace,
      'GET',
      `/return/${id}`,
      undefined,
      { fieldgroups: 'FULL' },
    );
  }

  returnFiles(storeId: string, marketplace: string, id: string) {
    return this.call<{ files?: EbayReturnFile[] }>(
      storeId,
      marketplace,
      'GET',
      `/return/${id}/files`,
    );
  }

  decideReturn(
    storeId: string,
    marketplace: string,
    id: string,
    body: {
      decision: 'APPROVE' | 'DECLINE' | 'OFFER_PARTIAL_REFUND';
      comments?: Text;
      partialRefundAmount?: PostOrderAmount;
    },
  ) {
    return this.call<unknown>(
      storeId,
      marketplace,
      'POST',
      `/return/${id}/decide`,
      body,
    );
  }

  refundReturn(
    storeId: string,
    marketplace: string,
    id: string,
    items: Array<{ type: string; amount: PostOrderAmount }>,
    message?: string,
  ) {
    const total = items.reduce((n, i) => n + i.amount.value, 0);
    return this.call<{ refundStatus?: string }>(
      storeId,
      marketplace,
      'POST',
      `/return/${id}/issue_refund`,
      {
        refundDetail: {
          itemizedRefundDetail: items.map((i) => ({
            refundFeeType: i.type,
            refundAmount: i.amount,
          })),
          totalAmount: {
            value: Math.round(total * 100) / 100,
            currency: items[0].amount.currency,
          },
        },
        ...(message ? { comments: { content: message } } : {}),
      },
    );
  }

  returnReceived(storeId: string, marketplace: string, id: string) {
    return this.call<unknown>(
      storeId,
      marketplace,
      'POST',
      `/return/${id}/mark_as_received`,
      {},
    );
  }

  // ─── Cancellations ───

  cancellations(storeId: string, marketplace: string, since: Date) {
    return this.call<{ cancellations?: EbayCancellation[]; total?: number }>(
      storeId,
      marketplace,
      'GET',
      '/cancellation/search',
      undefined,
      { role: 'SELLER', limit: PAGE, ...this.range('', since) },
    );
  }

  async getCancellation(storeId: string, marketplace: string, id: string) {
    const out = await this.call<
      EbayCancellation & { cancelDetail?: EbayCancellation }
    >(storeId, marketplace, 'GET', `/cancellation/${id}`);
    return out.cancelDetail ?? out;
  }

  canCancel(storeId: string, marketplace: string, orderId: string) {
    return this.call<CancelEligibility>(
      storeId,
      marketplace,
      'POST',
      '/cancellation/check_eligibility',
      { legacyOrderId: orderId },
    );
  }

  cancelOrder(
    storeId: string,
    marketplace: string,
    orderId: string,
    reason: string,
  ) {
    return this.call<{
      cancelId?: string;
      orderEligibilityResult?: CancelEligibility;
    }>(storeId, marketplace, 'POST', '/cancellation', {
      legacyOrderId: orderId,
      cancelReason: reason,
    });
  }

  approveCancellation(storeId: string, marketplace: string, id: string) {
    return this.call<unknown>(
      storeId,
      marketplace,
      'POST',
      `/cancellation/${id}/approve`,
    );
  }

  rejectCancellation(
    storeId: string,
    marketplace: string,
    id: string,
    shipped?: { trackingNumber?: string; date?: string },
  ) {
    return this.call<unknown>(
      storeId,
      marketplace,
      'POST',
      `/cancellation/${id}/reject`,
      {
        ...(shipped?.date ? { shipmentDate: { value: shipped.date } } : {}),
        ...(shipped?.trackingNumber
          ? { trackingNumber: shipped.trackingNumber }
          : {}),
      },
    );
  }

  // ─── Item not received ───

  inquiries(storeId: string, marketplace: string, since: Date) {
    return this.call<{
      members?: EbayInquirySummary[];
      totalNumberOfInquiries?: number;
    }>(storeId, marketplace, 'GET', '/inquiry/search', undefined, {
      limit: PAGE,
      ...this.range('inquiry_', since),
    });
  }

  getInquiry(storeId: string, marketplace: string, id: string) {
    return this.call<EbayInquiryDetail>(
      storeId,
      marketplace,
      'GET',
      `/inquiry/${id}`,
    );
  }

  /** eBay refunds the whole amount; it takes no other sum here. */
  refundInquiry(
    storeId: string,
    marketplace: string,
    id: string,
    message?: string,
  ) {
    return this.call<{ refundResult?: { refundStatus?: string } }>(
      storeId,
      marketplace,
      'POST',
      `/inquiry/${id}/issue_refund`,
      message ? { comments: { content: message } } : {},
    );
  }

  inquiryTracking(
    storeId: string,
    marketplace: string,
    id: string,
    shipment: {
      carrier: string;
      trackingNumber: string;
      date: string;
      message?: string;
    },
  ) {
    return this.call<unknown>(
      storeId,
      marketplace,
      'POST',
      `/inquiry/${id}/provide_shipment_info`,
      {
        shippedWithTracking: true,
        shippingCarrierName: shipment.carrier,
        trackingNumber: shipment.trackingNumber,
        shippingDate: { value: shipment.date },
        ...(shipment.message
          ? { sellerComments: { content: shipment.message } }
          : {}),
      },
    );
  }

  // ─── Cases ───

  cases(storeId: string, marketplace: string, since: Date) {
    return this.call<{
      members?: EbayCaseSummary[];
      totalNumberOfCases?: number;
    }>(storeId, marketplace, 'GET', '/casemanagement/search', undefined, {
      limit: PAGE,
      ...this.range('case_', since),
    });
  }

  getCase(storeId: string, marketplace: string, id: string) {
    return this.call<EbayCaseDetail>(
      storeId,
      marketplace,
      'GET',
      `/casemanagement/${id}`,
    );
  }

  /** A message to the buyer inside a return or an "item not received" request. */
  sendMessage(
    storeId: string,
    marketplace: string,
    kind: 'return' | 'inquiry',
    id: string,
    message: string,
  ) {
    return this.call<unknown>(
      storeId,
      marketplace,
      'POST',
      `/${kind}/${id}/send_message`,
      { message: { content: message } },
    );
  }
}
