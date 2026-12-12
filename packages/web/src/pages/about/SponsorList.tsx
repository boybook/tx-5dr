import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Button, Card, Chip } from '@heroui/react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { useSponsors, type Sponsor, type SponsorTier } from '../../hooks/useSponsors';
import { openExternal } from '../../utils/openExternal';

const TIER_ORDER: SponsorTier[] = ['gold', 'silver', 'bronze', 'individual'];

// HeroUI v3 chips have no secondary (purple) colour; bronze falls back to default.
const TIER_COLORS: Record<SponsorTier, 'warning' | 'default' | 'accent'> = {
  gold: 'warning',
  silver: 'default',
  bronze: 'default',
  individual: 'accent',
};

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase())
    .join('')
    .slice(0, 2);
}

const SPONSOR_URL = 'https://github.com/boybook/tx-5dr#-sponsor';

export const SponsorList: React.FC = () => {
  const { t } = useTranslation('about');
  const { sponsors, loading } = useSponsors();

  const grouped = useMemo(() => {
    const result: Record<SponsorTier, Sponsor[]> = {
      gold: [],
      silver: [],
      bronze: [],
      individual: [],
    };
    for (const s of sponsors) {
      const tier: SponsorTier = TIER_ORDER.includes(s.tier) ? s.tier : 'individual';
      result[tier].push(s);
    }
    return result;
  }, [sponsors]);

  const isEmpty = !loading && sponsors.length === 0;

  return (
    <Card className="gap-0 p-0 shadow-none">
      <Card.Header className="flex flex-col items-start gap-1 px-6 pt-5 pb-2">
        <h2 className="text-lg font-semibold text-foreground">{t('sponsors.title')}</h2>
        <p className="text-xs text-muted">{t('sponsors.subtitle')}</p>
      </Card.Header>
      <Card.Content className="flex flex-col gap-5 px-6 pb-5">
        {loading && (
          <p className="text-sm text-muted">{t('loading')}</p>
        )}

        {isEmpty && (
          <div className="flex flex-col items-center gap-3 py-6">
            <p className="text-sm text-muted">{t('sponsors.empty')}</p>
            <Button
              variant="secondary"
              size="sm"
              onPress={() => openExternal(SPONSOR_URL)}
            >
              {t('sponsors.becomeSponsor')}
            </Button>
          </div>
        )}

        {!loading && sponsors.length > 0 && TIER_ORDER.map((tier) => {
          const items = grouped[tier];
          if (!items || items.length === 0) return null;
          return (
            <div key={tier} className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-foreground uppercase tracking-wide">
                {t(`sponsors.tier.${tier}`)}
              </h3>
              <ul className="flex flex-col gap-3">
                {items.map((sponsor, idx) => (
                  <li
                    key={`${tier}-${sponsor.name}-${idx}`}
                    className="flex items-start gap-3"
                  >
                    <Avatar size="md" className="shrink-0">
                      {sponsor.avatar ? <Avatar.Image src={sponsor.avatar} alt={sponsor.name} /> : null}
                      <Avatar.Fallback>{initials(sponsor.name)}</Avatar.Fallback>
                    </Avatar>
                    <div className="flex flex-col flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {sponsor.url ? (
                          <a
                            href={sponsor.url}
                            onClick={(e) => {
                              e.preventDefault();
                              openExternal(sponsor.url!);
                            }}
                            className="text-foreground font-medium hover:underline cursor-pointer inline-flex items-center gap-1"
                          >
                            {sponsor.name}
                            <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-xs opacity-60" />
                          </a>
                        ) : (
                          <span className="text-foreground font-medium">{sponsor.name}</span>
                        )}
                        {sponsor.amount && (
                          <Chip size="sm" variant="soft" color={TIER_COLORS[tier]}>
                            <Chip.Label>
                              {sponsor.amount}
                            </Chip.Label>
                          </Chip>
                        )}
                        <span className="text-xs text-muted/75">
                          {t('sponsors.since', { date: sponsor.since })}
                        </span>
                      </div>
                      {sponsor.message && (
                        <p className="text-sm text-muted mt-1 italic">
                          “{sponsor.message}”
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </Card.Content>
    </Card>
  );
};
