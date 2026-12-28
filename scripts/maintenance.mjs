export async function maintenance(db, action, token, task) {
  let shouldRelease = true;
  const change = async (p_action) => {
    const { data, error } = await db.rpc('zhishi_maintenance', { p_action, p_token: token });
    if (error) throw error;
    if (p_action === action && data === false) shouldRelease = false;
    if (data !== true) throw Error('维护锁操作失败，请检查 zhishi_maintenance_state 及当前维护任务');
  };
  let result;
  try {
    // A lost response may follow a committed lock. Release is scoped to this token.
    await change(action);
    result = await task();
  } catch (error) {
    if (shouldRelease) {
      try {
        await change('release');
      } catch (releaseError) {
        throw new AggregateError([error, releaseError], '维护任务失败，且无法确认维护锁已释放');
      }
    }
    throw error;
  }
  await change('release');
  return result;
}
