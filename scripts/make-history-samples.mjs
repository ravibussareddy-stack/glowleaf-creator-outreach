// Writes mock past-conversation files in every supported format to samples/history/.
// Run: node scripts/make-history-samples.mjs
import fs from 'node:fs';
import * as XLSX from 'xlsx';

const dir = new URL('../samples/history/', import.meta.url);
fs.mkdirSync(dir, { recursive: true });
const w = (name, data) => fs.writeFileSync(new URL(name, dir), data);

// --- CSV: one row per message ---
const csv = [
  'conversation_id,sender,timestamp,message,outcome,final_fee,standard_fee,max_fee,niche',
  'H-001,brand,2026-09-02 10:00,"Hi Priya, we would like to offer ₹10,000 for 1 Reel and 2 Stories.",CONFIRMED,11000,10000,13000,Skincare',
  'H-001,creator,2026-09-02 10:20,"Thanks for reaching out! Could you do 12000?",,,,,',
  'H-001,brand,2026-09-02 11:00,"Thank you for your reply. We are able to offer ₹11,000 for the full scope.",,,,,',
  'H-001,creator,2026-09-02 11:25,"Yes, that works. Thank you.",,,,,',
  'H-002,brand,2026-09-03 09:30,"Hello Arnav, we would like to offer ₹8,000 for 1 Reel.",DECLINED,,8000,9500,Fitness',
  'H-002,creator,2026-09-04 18:40,"not interested",,,,,',
  'H-003,brand,2026-09-05 12:00,"Hi Zara, our offer is ₹9,000 for 1 Reel and 1 Post.",CONFIRMED,9000,9000,11000,Beauty',
  'H-003,creator,2026-09-05 12:15,"Sounds good, thanks so much. Happy to confirm.",,,,,',
].join('\n');
w('conversations.csv', csv);

// --- XLSX: same shape, different column names ---
const rows = [
  { Thread: 'H-004', From: 'Glowleaf', Date: '2026-09-08 10:00', Text: 'We would like to offer ₹12,000 for 2 Reels.', Status: 'confirmed', 'Agreed fee': 13000, Niche: 'Skincare' },
  { Thread: 'H-004', From: 'Creator', Date: '2026-09-08 10:40', Text: 'Thank you! Would 15000 be possible?' },
  { Thread: 'H-004', From: 'Glowleaf', Date: '2026-09-08 11:10', Text: 'Thank you for your reply. For the scope of this campaign we are able to offer ₹13,000.' },
  { Thread: 'H-004', From: 'Creator', Date: '2026-09-08 11:30', Text: 'Okay, deal. Thanks.' },
  { Thread: 'H-005', From: 'Glowleaf', Date: '2026-09-09 15:00', Text: 'We would like to offer ₹7,000 for 3 Stories.', Status: 'declined', Niche: 'Wellness' },
  { Thread: 'H-005', From: 'Creator', Date: '2026-09-10 21:15', Text: 'I need 15000 minimum.' },
  { Thread: 'H-005', From: 'Glowleaf', Date: '2026-09-10 22:00', Text: 'We are able to offer ₹8,500.' },
  { Thread: 'H-005', From: 'Creator', Date: '2026-09-11 23:30', Text: 'No, I will pass.' },
];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Past chats');
w('conversations.xlsx', XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));

// --- JSON: conversations with nested messages ---
w('conversations.json', JSON.stringify([
  {
    id: 'H-006', outcome: 'CONFIRMED', final_fee: 10500, standard_fee: 10000, max_fee: 12000, niche: 'Skincare',
    messages: [
      { from: 'brand', at: '2026-09-12T04:30:00Z', text: 'We would like to offer ₹10,000 for 1 Reel and 2 Stories.' },
      { from: 'creator', at: '2026-09-12T04:50:00Z', text: 'Thanks! Can we do 11000?' },
      { from: 'brand', at: '2026-09-12T05:30:00Z', text: 'Thank you for sharing your fee. We are able to offer ₹10,500.' },
      { from: 'creator', at: '2026-09-12T05:45:00Z', text: 'Yes, works for me. Thank you!' },
    ],
  },
  {
    id: 'H-007', outcome: 'DECLINED', standard_fee: 9000, max_fee: 10000, niche: 'Beauty',
    messages: [
      { from: 'brand', at: '2026-09-13T06:00:00Z', text: 'We would like to offer ₹9,000 for 1 Reel.' },
      { from: 'creator', at: '2026-09-14T14:00:00Z', text: 'My rate is 20000' },
      { from: 'brand', at: '2026-09-14T15:00:00Z', text: 'We are able to offer ₹10,000, our highest for this scope.' },
      { from: 'creator', at: '2026-09-15T16:00:00Z', text: 'Cannot do it at that price.' },
    ],
  },
], null, 2));

// --- TXT: transcript + WhatsApp export style ---
w('transcripts.txt', `=== Conversation: H-008 (Meghna) ===
Outcome: CONFIRMED 9500
Niche: Skincare
[2026-09-16 10:00] Brand: Hi Meghna, we would like to offer ₹9,000 for 1 Reel and 1 Post.
[2026-09-16 10:12] Meghna: Thank you! Could you do 10000?
[2026-09-16 10:45] Brand: Thank you for your reply. We are able to offer ₹9,500.
[2026-09-16 11:00] Meghna: Yes, thanks, that's fine.

=== Conversation: H-009 (Kunal) ===
Niche: Fitness
17/09/2026, 9:00 pm - Glowleaf: We would like to offer ₹8,000 for 1 Reel.
18/09/2026, 11:30 pm - Kunal: no thanks
`);

// --- EML: a single email reply ---
w('reply.eml', `From: Nisha Verma <nisha.creator@example.com>
To: partnerships@glowleaf.example
Subject: Re: [INV-H10] Collaboration invitation: Summer Glow
Date: Fri, 18 Sep 2026 10:30:00 +0530
Message-ID: <h10-2@example.com>
Content-Type: text/plain; charset=utf-8

Thank you for the offer, happy to go ahead at the stated fee.

On Fri, 18 Sep 2026 at 10:00, Glowleaf Partnerships wrote:
> We would like to offer Rs 9,000 for 1 Reel.
`);

// --- MBOX: a full thread ---
w('mailbox.mbox', `From partnerships@glowleaf.example Sat Sep 19 10:00:00 2026
From: Glowleaf Partnerships <partnerships@glowleaf.example>
To: rahul.creator@example.com
Subject: [INV-H11] Collaboration invitation: Summer Glow
Date: Sat, 19 Sep 2026 10:00:00 +0530
Message-ID: <h11-1@glowleaf.example>

Dear Rahul, we would like to offer Rs 10,000 for 1 Reel and 2 Stories.

From rahul.creator@example.com Sat Sep 19 13:00:00 2026
From: Rahul <rahul.creator@example.com>
To: partnerships@glowleaf.example
Subject: Re: [INV-H11] Collaboration invitation: Summer Glow
Date: Sat, 19 Sep 2026 13:00:00 +0530
Message-ID: <h11-2@example.com>

Thanks. I would need 13000 for this.

From partnerships@glowleaf.example Sat Sep 19 14:00:00 2026
From: Glowleaf Partnerships <partnerships@glowleaf.example>
To: rahul.creator@example.com
Subject: Re: [INV-H11] Collaboration invitation: Summer Glow
Date: Sat, 19 Sep 2026 14:00:00 +0530
Message-ID: <h11-3@glowleaf.example>

Thank you for your reply. We are able to offer Rs 11,000.

From rahul.creator@example.com Sat Sep 19 18:00:00 2026
From: Rahul <rahul.creator@example.com>
To: partnerships@glowleaf.example
Subject: Re: [INV-H11] Collaboration invitation: Summer Glow
Date: Sat, 19 Sep 2026 18:00:00 +0530
Message-ID: <h11-4@example.com>

Okay, deal. Thank you.
`);
console.log('wrote', fs.readdirSync(dir).join(', '));
