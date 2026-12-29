'use client';

import { useState } from 'react';
import BookingFlow, { type FlowMeeting } from './BookingFlow';
import { MeetingList } from './MeetingList';

export function BookingEmbed({ slug, hostName, bio, meetings, servedOn }: {
  slug: string;
  hostName: string;
  bio: string;
  meetings: FlowMeeting[];
  servedOn: string;
}) {
  const [selected, select] = useState<FlowMeeting | null>(meetings.length === 1 ? meetings[0]! : null);
  return selected ? (
    <BookingFlow slug={slug} hostName={hostName} meeting={selected} servedOn={servedOn} embedded
      onBack={meetings.length > 1 ? () => select(null) : undefined} />
  ) : (
    <MeetingList slug={slug} hostName={hostName} bio={bio} meetings={meetings} choose={select} />
  );
}
