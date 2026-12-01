export async function resolve(specifier, context, next) {
    if (specifier.startsWith('gi://') || specifier.startsWith('resource://') || specifier === 'cairo')
        return {url: 'data:text/javascript,export default {}', shortCircuit: true};
    return next(specifier, context);
}
