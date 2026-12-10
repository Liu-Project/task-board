export function UserAvatar({
  name,
  color,
  size = 26
}: {
  name: string;
  color?: string;
  size?: number;
}) {
  return (
    <span
      className="user-avatar"
      title={name}
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: color || '#4F46E5',
        color: '#fff',
        fontSize: Math.max(11, size * 0.44),
        border: '2px solid rgba(255,255,255,0.65)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        lineHeight: 1,
        userSelect: 'none'
      }}
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function AvatarGroup({
  users,
  max = 4,
  size = 24
}: {
  users: { id: number; displayName: string; avatarColor: string }[];
  max?: number;
  size?: number;
}) {
  const shown = users.slice(0, max);
  const rest = users.length - shown.length;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
      {shown.map((u, idx) => (
        <span key={u.id} style={{ marginLeft: idx === 0 ? 0 : -8, display: 'inline-flex' }}>
          <UserAvatar name={u.displayName} color={u.avatarColor} size={size} />
        </span>
      ))}
      {rest > 0 && (
        <span
          title={`还有 ${rest} 人`}
          style={{
            marginLeft: -8,
            width: size,
            height: size,
            borderRadius: '50%',
            background: '#e6e6f2',
            color: '#666',
            fontSize: 11,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          +{rest}
        </span>
      )}
    </span>
  );
}
