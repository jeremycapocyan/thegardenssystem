"use client";
import { useEffect, useId, useRef, useState } from "react";
import { money, type trend } from "@/lib/finance";

export function CashFlowChart({
  points,
}: {
  points: ReturnType<typeof trend>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const gradient = useId();
  const [width, setWidth] = useState(800);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => {
      const style = getComputedStyle(element);
      setWidth(
        Math.max(
          280,
          Math.round(
            element.clientWidth -
              parseFloat(style.paddingLeft) -
              parseFloat(style.paddingRight),
          ),
        ),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const height = 270,
    left = 53,
    right = 12,
    top = 24,
    bottom = 38;
  // Refund-only periods can have negative income; include every series in the axis.
  const values = points.flatMap((p) => [p.income, p.expense, p.payoutBasis]);
  const low = Math.min(0, ...values),
    high = Math.max(10000, ...values);
  const rough = (high - low) / 4,
    magnitude = 10 ** Math.floor(Math.log10(rough));
  const interval =
    ([1, 2, 2.5, 5, 10].find((v) => v >= rough / magnitude) ?? 10) * magnitude;
  const max = Math.ceil(high / interval) * interval,
    min = Math.floor(low / interval) * interval;
  const tickCount = Math.round((max - min) / interval);
  const y = (value: number) =>
    top + ((max - value) / (max - min)) * (height - top - bottom);
  const step = (width - left - right) / Math.max(1, points.length);
  const x = (i: number) => left + step * (i + 0.5);
  const zero = y(0),
    barWidth = Math.min(15, step * 0.28);
  const labelStride = Math.max(1, Math.ceil(58 / step));
  const hasData = points.some((p) => p.income || p.expense || p.payoutBasis);
  const selectedIndex = points.findIndex((p) => p.start === selected);
  const activeIndex = Math.min(
    points.length - 1,
    hovered ?? (selectedIndex < 0 ? points.length - 1 : selectedIndex),
  );
  const active = points[activeIndex];
  const line = points.map((p, i) => `${x(i)},${y(p.payoutBasis)}`).join(" ");
  return (
    <div className="cash-chart" ref={container}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Income and recorded payment bars with a payout basis trend line. Use the period selector or data table for exact values."
        onPointerMove={(event) => {
          if (event.pointerType !== "mouse") return;
          const box = event.currentTarget.getBoundingClientRect();
          const index = Math.floor(
            (((event.clientX - box.left) * width) / box.width - left) / step,
          );
          setHovered(Math.max(0, Math.min(points.length - 1, index)));
        }}
        onPointerLeave={() => setHovered(null)}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const index = Math.max(
            0,
            Math.min(
              points.length - 1,
              Math.floor(
                (((event.clientX - box.left) * width) / box.width - left) /
                  step,
              ),
            ),
          );
          if (points[index]) setSelected(points[index].start);
        }}
      >
        <title>Income, recorded payments and owner payout basis</title>
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--green)" stopOpacity=".13" />
            <stop offset="100%" stopColor="var(--green)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {Array.from({ length: tickCount + 1 }, (_, i) => {
          const amount = max - interval * i;
          return (
            <g key={i}>
              <line
                x1={left}
                x2={width - right}
                y1={y(amount)}
                y2={y(amount)}
                stroke="var(--line)"
                strokeDasharray="3 5"
              />
              <text
                x={left - 10}
                y={y(amount) + 4}
                textAnchor="end"
                className="chart-tick"
              >
                {new Intl.NumberFormat("en-PH", {
                  notation: "compact",
                  maximumFractionDigits: 1,
                }).format(amount / 100)}
              </text>
            </g>
          );
        })}
        <text x={left} y={12} className="chart-tick">
          PHP
        </text>
        {hasData && active && (
          <rect
            x={x(activeIndex) - step / 2 + 1}
            y={top}
            width={Math.max(0, step - 2)}
            height={height - top - bottom}
            rx="6"
            fill="var(--chart-highlight)"
          />
        )}
        {hasData && (
          <polygon
            points={`${x(0)},${zero} ${line} ${x(points.length - 1)},${zero}`}
            fill={`url(#${gradient})`}
          />
        )}
        {points.map((p, i) => (
          <g key={p.start}>
            <rect
              className="chart-bar"
              x={x(i) - barWidth - 1}
              y={Math.min(zero, y(p.income))}
              width={barWidth}
              height={Math.abs(zero - y(p.income))}
              rx={3}
              fill="var(--burgundy)"
            >
              <title>
                {p.label}: income {money(p.income)}
              </title>
            </rect>
            <rect
              className="chart-bar"
              x={x(i) + 1}
              y={Math.min(zero, y(p.expense))}
              width={barWidth}
              height={Math.abs(zero - y(p.expense))}
              rx={3}
              fill="var(--gold)"
            >
              <title>
                {p.label}: recorded payments {money(p.expense)}
              </title>
            </rect>
            {(i === points.length - 1 ||
              (i % labelStride === 0 &&
                points.length - 1 - i >= labelStride * 0.65)) && (
              <text
                x={x(i)}
                y={height - 12}
                textAnchor="middle"
                className="chart-tick"
              >
                {p.label}
              </text>
            )}
          </g>
        ))}
        {hasData && (
          <polyline
            className="chart-trend"
            points={line}
            fill="none"
            stroke="var(--green)"
            strokeWidth={2.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {hasData && active && (
          <circle
            cx={x(activeIndex)}
            cy={y(active.payoutBasis)}
            r="4.5"
            fill="var(--green)"
            stroke="var(--white)"
            strokeWidth="2"
          />
        )}
        {!hasData && (
          <text
            x={width / 2}
            y={height / 2}
            textAnchor="middle"
            className="chart-empty"
          >
            Your transactions will appear here
          </text>
        )}
      </svg>
      {active && (
        <div className="chart-inspector">
          <label className="chart-period">
            <span>Inspect a period</span>
            <select
              aria-label="Inspect chart period"
              value={active.start}
              onChange={(event) => {
                setSelected(event.target.value);
                setHovered(null);
              }}
            >
              {points.map((p) => (
                <option key={p.start} value={p.start}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <dl aria-label={`Chart values for ${active.label}`}>
            <div>
              <dt>Income</dt>
              <dd>{money(active.income)}</dd>
            </div>
            <div>
              <dt>Payments</dt>
              <dd>{money(active.expense)}</dd>
            </div>
            <div>
              <dt>Payout basis</dt>
              <dd className={active.payoutBasis < 0 ? "negative" : ""}>
                {money(active.payoutBasis)}
              </dd>
            </div>
          </dl>
        </div>
      )}
      <details className="chart-data">
        <summary>View chart data</summary>
        <div className="table-scroll">
          <table>
            <caption className="sr-only">
              Income, recorded payments and payout basis by period
            </caption>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col" className="number">
                  Income
                </th>
                <th scope="col" className="number">
                  Payments
                </th>
                <th scope="col" className="number">
                  Payout basis
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.start}>
                  <th scope="row">{p.label}</th>
                  <td className="number">{money(p.income)}</td>
                  <td className="number">{money(p.expense)}</td>
                  <td className="number">{money(p.payoutBasis)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export function ExpenseMix({
  entries,
}: {
  entries: { name: string; amount: number }[];
}) {
  const sorted = entries
    .filter((e) => e.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  const visible = sorted.slice(0, 4);
  if (sorted.length > 4)
    visible.push({
      name: "Other categories",
      amount: sorted.slice(4).reduce((s, e) => s + e.amount, 0),
    });
  const total = visible.reduce((s, e) => s + e.amount, 0);
  const colors = [
    "var(--burgundy)",
    "var(--gold)",
    "var(--green)",
    "var(--navy)",
    "var(--chart-other)",
  ];
  let angle = 0;
  const segments = visible.map((entry, i) => {
    const start = angle;
    angle += (entry.amount / total) * 360;
    return `${colors[i]} ${start}deg ${angle}deg`;
  });
  return (
    <div className="expense-mix">
      <div
        className="donut"
        role="img"
        aria-label={
          total
            ? visible.map((e) => `${e.name}: ${money(e.amount)}`).join("; ")
            : "No recorded payments in the selected period"
        }
        style={{
          background: total
            ? `conic-gradient(${segments.join(",")})`
            : "var(--line)",
        }}
      >
        <div>
          <span>Total payments</span>
          <strong>{money(total)}</strong>
        </div>
      </div>
      <div className="mix-legend">
        {visible.map((entry, i) => (
          <div className="mix-entry" key={entry.name}>
            <div className="mix-entry-label">
              <span>
                <i style={{ background: colors[i] }} aria-hidden="true" />
                {entry.name}
              </span>
              <strong>{money(entry.amount)}</strong>
            </div>
            <div className="mix-entry-track" aria-hidden="true">
              <span
                style={{
                  background: colors[i],
                  transform: `scaleX(${entry.amount / total})`,
                }}
              />
            </div>
            <small>
              {new Intl.NumberFormat("en-PH", {
                style: "percent",
                maximumFractionDigits: 1,
              }).format(entry.amount / total)}{" "}
              of payments
            </small>
          </div>
        ))}
        {!total && (
          <p className="muted">Categories appear after your first payment.</p>
        )}
      </div>
    </div>
  );
}
