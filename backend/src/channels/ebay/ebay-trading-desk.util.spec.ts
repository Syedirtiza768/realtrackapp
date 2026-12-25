import {
  assertTradingOk,
  bestOffersRequest,
  inboxText,
  leaveFeedbackRequest,
  memberMessagesRequest,
  messageToBuyerRequest,
  offerAnswerResult,
  parseAwaitingFeedback,
  parseBestOffers,
  parseFeedback,
  parseInbox,
  parseMemberMessages,
  plainTitle,
  replyToFeedbackRequest,
  replyToQuestionRequest,
  respondToOfferRequest,
  tradingFailure,
  words,
  xmlEscape,
} from './ebay-trading-desk.util.js';

// Shapes copied from eBay's real answers (2026-12-25), with invented people.

const QUESTIONS = `<?xml version="1.0" encoding="UTF-8"?>
<GetMemberMessagesResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>
<MemberMessage>
<MemberMessageExchange><Item><ItemID>110000000001</ItemID><ListingDetails><ViewItemURL>https://www.ebay.com/itm/110000000001</ViewItemURL></ListingDetails>
<Seller><UserID>thestore</UserID></Seller><SellingStatus><CurrentPrice currencyID="USD">41.99</CurrentPrice></SellingStatus>
<Title>L.L.Bean Women&apos;s Navy Fair Isle Sweater &amp;amp; Hat</Title></Item>
<Question><MessageType>AskSellerQuestion</MessageType><QuestionType>General</QuestionType><DisplayToPublic>false</DisplayToPublic>
<SenderID>buyer_one</SenderID><SenderEmail>hidden@members.ebay.com</SenderEmail><RecipientID>thestore</RecipientID>
<Subject>buyer_one sent a message about L.L.Bean</Subject><Body>I&amp;#039;m between sizes. Is it &amp;lt; 20 inches?</Body>
<MessageID>6600000000001</MessageID></Question>
<MessageStatus>Unanswered</MessageStatus><CreationDate>2026-12-20T07:24:48.000Z</CreationDate></MemberMessageExchange>
<MemberMessageExchange><Item><ItemID>110000000003</ItemID><Title>BOSS Polo</Title></Item>
<Question><QuestionType>Shipping</QuestionType><SenderID>buyer_two</SenderID><Subject>Shipping</Subject><Body>When will it ship?</Body>
<MessageID>6600000000002</MessageID></Question>
<Response>Tomorrow morning.</Response>
<MessageMedia><MediaURL>https://i.ebayimg.com/00/s/photo.jpg</MediaURL><MediaName>photo</MediaName></MessageMedia>
<MessageStatus>Answered</MessageStatus><CreationDate>2026-12-21T18:50:53.000Z</CreationDate></MemberMessageExchange>
</MemberMessage>
<PaginationResult><TotalNumberOfPages>54</TotalNumberOfPages><TotalNumberOfEntries>162</TotalNumberOfEntries></PaginationResult>
</GetMemberMessagesResponse>`;

const INBOX = `<GetMyMessagesResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><Messages>
<Message><Sender>buyer_one</Sender><RecipientUserID>thestore</RecipientUserID><Subject>Re: thestore sent a message about Levi&apos;s 501</Subject>
<MessageID>210000000001</MessageID><Flagged>false</Flagged><Read>false</Read><ReceiveDate>2026-12-24T04:45:26.000Z</ReceiveDate>
<ItemID>110000000004</ItemID><ResponseDetails><ResponseEnabled>true</ResponseEnabled></ResponseDetails>
<Folder><FolderID>0</FolderID></Folder><MessageType>ResponseToASQQuestion</MessageType><Replied>false</Replied><ItemTitle>Levi&apos;s 501</ItemTitle></Message>
<Message><Sender>eBay</Sender><Subject>We sent your payout</Subject><MessageID>210000000002</MessageID><Read>true</Read>
<ReceiveDate>2026-12-23T23:29:03.000Z</ReceiveDate><ResponseDetails><ResponseEnabled>false</ResponseEnabled></ResponseDetails><Replied>false</Replied></Message>
</Messages></GetMyMessagesResponse>`;

const INBOX_TEXT = `<GetMyMessagesResponse><Ack>Success</Ack><Messages><Message><MessageID>210000000001</MessageID>
<Text>&lt;html&gt;&lt;head&gt;&lt;style&gt;p{color:red}&lt;/style&gt;&lt;/head&gt;&lt;body&gt;&lt;!-- hidden --&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;p&gt;New message from: buyer_one&lt;/p&gt;&lt;div&gt;Thanks, it fits &amp;amp; looks great&lt;br&gt;Bye&lt;/div&gt;&lt;/body&gt;&lt;/html&gt;</Text>
</Message></Messages></GetMyMessagesResponse>`;

const OFFERS = `<GetBestOffersResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Warning</Ack>
<Errors><ShortMessage>Only &quot;Active&quot; offers are returned for this request.</ShortMessage><SeverityCode>Warning</SeverityCode></Errors>
<ItemBestOffersArray><ItemBestOffers><Role>Seller</Role><BestOfferArray>
<BestOffer><BestOfferID>9001</BestOfferID><ExpirationTime>2026-12-27T10:00:00.000Z</ExpirationTime>
<Buyer><UserID>buyer_three</UserID><FeedbackScore>212</FeedbackScore></Buyer>
<Price currencyID="USD">30.0</Price><Status>Pending</Status><Quantity>1</Quantity>
<BuyerMessage>Would you take 30?</BuyerMessage><BestOfferCodeType>BuyerBestOffer</BestOfferCodeType></BestOffer>
</BestOfferArray><Item><ItemID>110000000009</ItemID><BuyItNowPrice currencyID="USD">45.0</BuyItNowPrice><Title>Wool coat</Title></Item>
</ItemBestOffers></ItemBestOffersArray></GetBestOffersResponse>`;

const FEEDBACK = `<GetFeedbackResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>
<FeedbackDetailArray>
<FeedbackDetail><CommentingUser>buyer_four</CommentingUser><CommentingUserScore>198</CommentingUserScore>
<CommentText>Order delivered on time &amp;amp; as described</CommentText><CommentTime>2026-12-24T08:34:40.000Z</CommentTime>
<CommentType>Positive</CommentType><ItemID>110000000005</ItemID><Role>Seller</Role><FeedbackID>3000000000010</FeedbackID>
<TransactionID>10000000000005</TransactionID><OrderLineItemID>110000000005-10000000000005</OrderLineItemID>
<ItemTitle>Navy tee</ItemTitle><ItemPrice currencyID="USD">65.0</ItemPrice></FeedbackDetail>
<FeedbackDetail><CommentingUser>buyer_five</CommentingUser><CommentText>Smaller than stated</CommentText><CommentType>Negative</CommentType>
<ItemID>110000000006</ItemID><FeedbackID>3000000000011</FeedbackID><FeedbackResponse>Sorry, refunded in full.</FeedbackResponse>
<ItemPrice currencyID="GBP">58.0</ItemPrice></FeedbackDetail>
</FeedbackDetailArray>
<FeedbackDetailItemTotal>347</FeedbackDetailItemTotal>
<FeedbackSummary><UniqueNegativeFeedbackCount>1</UniqueNegativeFeedbackCount><UniquePositiveFeedbackCount>339</UniquePositiveFeedbackCount><UniqueNeutralFeedbackCount>0</UniqueNeutralFeedbackCount></FeedbackSummary>
<FeedbackScore>338</FeedbackScore>
<PaginationResult><TotalNumberOfPages>7</TotalNumberOfPages><TotalNumberOfEntries>347</TotalNumberOfEntries></PaginationResult>
</GetFeedbackResponse>`;

const AWAITING = `<GetItemsAwaitingFeedbackResponse><Ack>Success</Ack><ItemsAwaitingFeedback><TransactionArray>
<Transaction><Buyer><UserID>buyer_six</UserID></Buyer><Item><ItemID>110000000007</ItemID><ListingDetails><EndTime>2026-12-20T00:00:00.000Z</EndTime></ListingDetails><Title>Diesel jeans</Title></Item>
<TransactionID>10085900000001</TransactionID><FeedbackLeft><CommentType>Positive</CommentType></FeedbackLeft><OrderLineItemID>110000000007-10085900000001</OrderLineItemID></Transaction>
<Transaction><Buyer><UserID>buyer_seven</UserID></Buyer><Item><ItemID>110000000008</ItemID><Title>Adidas jacket</Title></Item>
<TransactionID>10085900000002</TransactionID><OrderLineItemID>110000000008-10085900000002</OrderLineItemID></Transaction>
<Transaction><Item><ItemID>999</ItemID><Seller><UserID>other</UserID></Seller></Item><TransactionID>1</TransactionID></Transaction>
</TransactionArray><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages><TotalNumberOfEntries>3</TotalNumberOfEntries></PaginationResult></ItemsAwaitingFeedback></GetItemsAwaitingFeedbackResponse>`;

describe('Trading answers for the store workspace', () => {
  it('reads buyer questions, with words eBay escaped twice', () => {
    const { questions, total, pages } = parseMemberMessages(QUESTIONS);
    expect(total).toBe(162);
    expect(pages).toBe(54);
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({
      messageId: '6600000000001',
      status: 'Unanswered',
      buyer: 'buyer_one',
      body: "I'm between sizes. Is it < 20 inches?",
      itemId: '110000000001',
      itemTitle: "L.L.Bean Women's Navy Fair Isle Sweater & Hat",
      questionType: 'General',
      askedAt: '2026-12-20T07:24:48.000Z',
      answers: [],
      pictures: [],
    });
    expect(questions[1].answers).toEqual(['Tomorrow morning.']);
    expect(questions[1].pictures).toEqual([
      'https://i.ebayimg.com/00/s/photo.jpg',
    ]);
    // The buyer's e-mail address is never passed on.
    expect(JSON.stringify(questions)).not.toContain('members.ebay.com');
  });

  it('reads the inbox list', () => {
    const inbox = parseInbox(INBOX);
    expect(inbox).toHaveLength(2);
    expect(inbox[0]).toMatchObject({
      messageId: '210000000001',
      sender: 'buyer_one',
      subject: "Re: thestore sent a message about Levi's 501",
      read: false,
      replied: false,
      itemId: '110000000004',
      itemTitle: "Levi's 501",
      type: 'ResponseToASQQuestion',
      canReply: true,
    });
    expect(inbox[1]).toMatchObject({
      sender: 'eBay',
      read: true,
      canReply: false,
      itemId: null,
    });
  });

  it('keeps only the words of an inbox message', () => {
    const [message] = inboxText(INBOX_TEXT);
    expect(message.messageId).toBe('210000000001');
    expect(message.text).toBe(
      'New message from: buyer_one\nThanks, it fits & looks great\nBye',
    );
  });

  it('reads waiting offers and ignores a warning', () => {
    expect(tradingFailure(OFFERS)).toBeNull();
    expect(parseBestOffers(assertTradingOk(OFFERS))).toEqual([
      {
        offerId: '9001',
        itemId: '110000000009',
        itemTitle: 'Wool coat',
        listPrice: { value: 45, currency: 'USD' },
        offer: { value: 30, currency: 'USD' },
        quantity: 1,
        status: 'Pending',
        kind: 'BuyerBestOffer',
        buyer: 'buyer_three',
        buyerFeedback: 212,
        buyerMessage: 'Would you take 30?',
        sellerMessage: null,
        expiresAt: '2026-12-27T10:00:00.000Z',
      },
    ]);
    expect(
      parseBestOffers(
        '<GetBestOffersResponse><ItemBestOffersArray/></GetBestOffersResponse>',
      ),
    ).toEqual([]);
  });

  it('reads feedback with its summary', () => {
    const found = parseFeedback(FEEDBACK);
    expect(found.total).toBe(347);
    expect(found.pages).toBe(7);
    expect(found.summary).toEqual({
      score: 338,
      positive: 339,
      neutral: 0,
      negative: 1,
      positivePercent: 99.7,
    });
    expect(found.entries[0]).toMatchObject({
      feedbackId: '3000000000010',
      from: 'buyer_four',
      fromScore: 198,
      rating: 'Positive',
      text: 'Order delivered on time & as described',
      price: { value: 65, currency: 'USD' },
      orderLineItemId: '110000000005-10000000000005',
      reply: null,
    });
    expect(found.entries[1]).toMatchObject({
      rating: 'Negative',
      reply: 'Sorry, refunded in full.',
      price: { value: 58, currency: 'GBP' },
    });
  });

  it('lists only sales the store still has to rate', () => {
    const { items } = parseAwaitingFeedback(AWAITING);
    expect(items).toEqual([
      {
        itemId: '110000000008',
        itemTitle: 'Adidas jacket',
        buyer: 'buyer_seven',
        transactionId: '10085900000002',
        orderLineItemId: '110000000008-10085900000002',
        endedAt: null,
      },
    ]);
  });

  it("gives eBay's own words when a call fails", () => {
    const xml = `<X><Ack>Failure</Ack><Errors><ShortMessage>Short</ShortMessage><LongMessage>The offer has expired.</LongMessage><SeverityCode>Error</SeverityCode></Errors>
      <Errors><LongMessage>Just a note</LongMessage><SeverityCode>Warning</SeverityCode></Errors></X>`;
    expect(tradingFailure(xml)).toBe('The offer has expired.');
    expect(() => assertTradingOk(xml)).toThrow('The offer has expired.');
    expect(tradingFailure('<X><Ack>Failure</Ack></X>')).toBe('eBay refused it');
  });

  it('reports the one offer eBay refused in an answer', () => {
    const xml = `<R><Ack>Success</Ack><RespondToBestOffer>
      <BestOffer><BestOfferID>1</BestOfferID><CallStatus>Success</CallStatus></BestOffer>
      <BestOffer><BestOfferID>2</BestOfferID><CallStatus>Failure</CallStatus><LongMessage>Offer no longer open.</LongMessage></BestOffer>
    </RespondToBestOffer></R>`;
    expect(offerAnswerResult(xml, '1')).toBeNull();
    expect(offerAnswerResult(xml, '2')).toBe('Offer no longer open.');
  });

  it('shows a title without the escapes it was stored with', () => {
    expect(plainTitle('Lululemon Men&apos;s Pants &amp; Belt')).toBe(
      "Lululemon Men's Pants & Belt",
    );
    expect(plainTitle('Plain title 50% wool')).toBe('Plain title 50% wool');
  });

  it('decodes words once more only when something is left to decode', () => {
    expect(words('<T>Tom &amp;amp; Jerry</T>', 'T')).toBe('Tom & Jerry');
    expect(words('<T>50% off</T>', 'T')).toBe('50% off');
    expect(words('<T>x</T>', 'Missing')).toBeNull();
  });
});

describe('Trading requests for the store workspace', () => {
  const evil = `</Body><ItemID>1</ItemID> "it's" & more`;

  it('escapes everything a person typed', () => {
    expect(xmlEscape(evil)).toBe(
      '&lt;/Body&gt;&lt;ItemID&gt;1&lt;/ItemID&gt; &quot;it&apos;s&quot; &amp; more',
    );
    const reply = replyToQuestionRequest({
      parentMessageId: '665',
      buyer: 'buyer_one',
      body: evil,
      itemId: '377',
    });
    expect(reply).toContain(`<Body>${xmlEscape(evil)}</Body>`);
    expect(reply.match(/<ItemID>/g)).toHaveLength(1);
    expect(reply).toContain('<ParentMessageID>665</ParentMessageID>');
    expect(reply).toContain('<DisplayToPublic>false</DisplayToPublic>');
    expect(
      messageToBuyerRequest({
        itemId: '377',
        buyer: 'b',
        subject: evil,
        body: 'x',
      }),
    ).toContain(`<Subject>${xmlEscape(evil)}</Subject>`);
    expect(
      replyToFeedbackRequest({ feedbackId: '1', buyer: 'b', text: evil }),
    ).toContain(`<ResponseText>${xmlEscape(evil)}</ResponseText>`);
  });

  it('asks for questions by date, and only waiting ones on request', () => {
    const from = new Date('2026-11-25T00:00:00.000Z');
    const to = new Date('2026-12-25T00:00:00.000Z');
    const all = memberMessagesRequest({ from, to });
    expect(all).toContain(
      '<StartCreationTime>2026-11-25T00:00:00.000Z</StartCreationTime>',
    );
    expect(all).toContain(
      '<EndCreationTime>2026-12-25T00:00:00.000Z</EndCreationTime>',
    );
    expect(all).not.toContain('MessageStatus');
    expect(
      memberMessagesRequest({ from, to, status: 'Unanswered', page: 3 }),
    ).toContain('<MessageStatus>Unanswered</MessageStatus>');
    expect(memberMessagesRequest({ from, to, page: 3 })).toContain(
      '<PageNumber>3</PageNumber>',
    );
  });

  it('answers an offer', () => {
    expect(bestOffersRequest({ status: 'Active' })).toContain(
      '<BestOfferStatus>Active</BestOfferStatus>',
    );
    const accept = respondToOfferRequest('377', '9001', { action: 'Accept' });
    expect(accept).toContain('<Action>Accept</Action>');
    expect(accept).not.toContain('CounterOffer');
    expect(accept).not.toContain('SellerResponse');
    const counter = respondToOfferRequest('377', '9001', {
      action: 'Counter',
      price: 38.5,
      currency: 'USD',
      quantity: 1,
      message: 'Best I can do',
    });
    expect(counter).toContain(
      '<CounterOfferPrice currencyID="USD">38.50</CounterOfferPrice>',
    );
    expect(counter).toContain('<CounterOfferQuantity>1</CounterOfferQuantity>');
    expect(counter).toContain('<SellerResponse>Best I can do</SellerResponse>');
  });

  it('leaves positive feedback only, named by the order line when it is known', () => {
    const byLine = leaveFeedbackRequest({
      itemId: '377',
      buyer: 'b',
      text: 'Great buyer',
      transactionId: '1',
      orderLineItemId: '377-1',
    });
    expect(byLine).toContain('<CommentType>Positive</CommentType>');
    expect(byLine).toContain('<OrderLineItemID>377-1</OrderLineItemID>');
    expect(byLine).not.toContain('TransactionID');
    expect(
      leaveFeedbackRequest({
        itemId: '377',
        buyer: 'b',
        text: 'x',
        transactionId: '1',
      }),
    ).toContain('<TransactionID>1</TransactionID>');
  });
});
