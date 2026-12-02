import type { MemberPlan, MemberPlanId } from '../memberPlans'
import './memberRoles.css'
import './MemberPlanPicker.css'

interface Props {
  plans: readonly MemberPlan[]
  selectedId: MemberPlanId | null
  onSelect: (id: MemberPlanId) => void
  /** `rows` is the plan list of the membership page. `tiles` is the compact choice of the offer. */
  layout: 'rows' | 'tiles'
  label: string
}

// One radio group for the member plans. The membership page and the in-place offer both render
// it, so a plan always reads the same: name, badge, detail, amount and period.
export function MemberPlanPicker({ plans, selectedId, onSelect, layout, label }: Props) {
  // Four tiles make two rows of two: a row of four leaves no room for a name next to its price.
  const pairs = layout === 'tiles' && plans.length > 3
  return (
    <div className={`member-plans member-plans--${layout}${pairs ? ' member-plans--pairs' : ''}`} role="radiogroup" aria-label={label}>
      {plans.map((plan) => {
        const selected = plan.id === selectedId
        return (
          <button
            key={plan.id}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`member-plan${selected ? ' is-selected' : ''}${plan.planKey ? ' is-campaign' : ''}`}
            data-plan={plan.id}
            onClick={() => onSelect(plan.id)}
          >
            <span className="member-plan-dot" aria-hidden="true" />
            <span className="member-plan-text">
              <span className="member-plan-name">
                <strong>{plan.name}</strong>
                {plan.tag && <em className="member-plan-tag">{plan.tag}</em>}
              </span>
              <small className="member-plan-detail">{plan.detail}</small>
            </span>
            <span className="member-plan-price">
              {plan.was && <s className="member-plan-was">{plan.was}</s>}
              <b>{plan.amount}</b>
              <small>{plan.period}</small>
            </span>
          </button>
        )
      })}
    </div>
  )
}
