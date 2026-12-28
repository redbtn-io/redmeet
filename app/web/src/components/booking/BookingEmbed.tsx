'use client';

import { useState } from 'react';
import BookingFlow, { type FlowMeeting } from './BookingFlow';
import { MeetingList } from './MeetingList';

export function BookingEmbed({ slug, hostName, bio, meetings }: {
  slug: string;
  hostName: string;
  bio: string;
  meetings: FlowMeeting[];
}) {
  const [selected, select] = useState<FlowMeeting | null>(meetings.length === 1 ? meetings[0]! : null);
  return selected ? (
    <BookingFlow slug={slug} hostName={hostName} meeting={selected} embedded
      onBack={meetings.length > 1 ? () => select(null) : undefined} />
  ) : (
    <MeetingList slug={slug} hostName={hostName} bio={bio} meetings={meetings} choose={select} />
  );
}
