import {
	ADDITION,
	Brush,
	Evaluator,
	HOLLOW_INTERSECTION,
	HOLLOW_SUBTRACTION,
	INTERSECTION,
	REVERSE_SUBTRACTION,
	SUBTRACTION,
} from '../src';
import { BoxGeometry, MeshStandardMaterial } from 'three';

// validates that the groups, material indices, draw range and index buffer all
// describe the same set of triangles
function validateRenderableGeometry( target, label ) {

	const { groups, index, drawRange, attributes } = target.geometry;
	let total = 0;
	for ( const group of groups ) {

		if ( group.count === 0 ) {

			throw new Error( `${ label }: contains an empty group` );

		}

		if ( group.start !== total ) {

			throw new Error( `${ label }: group starts at ${ group.start }, expected ${ total }` );

		}

		if ( group.start + group.count > index.count ) {

			throw new Error( `${ label }: group extends beyond the index buffer` );

		}

		if ( Array.isArray( target.material ) && group.materialIndex >= target.material.length ) {

			throw new Error( `${ label }: materialIndex ${ group.materialIndex } is out of range` );

		}

		total += group.count;

	}

	if ( total !== drawRange.count ) {

		throw new Error( `${ label }: group triangle count ${ total } does not match draw range ${ drawRange.count }` );

	}

	if ( drawRange.start !== 0 ) {

		throw new Error( `${ label }: draw range must start at 0` );

	}

	const vertexCount = attributes.position.count;
	for ( let i = 0; i < drawRange.count; i ++ ) {

		if ( index.array[ i ] >= vertexCount ) {

			throw new Error( `${ label }: index references a vertex outside the geometry` );

		}

	}

}

function makeMultiMaterialBox( x = 0 ) {

	const materials = [];
	for ( let i = 0; i < 6; i ++ ) {

		const material = new MeshStandardMaterial();
		material.name = `material_${ i }`;
		materials.push( material );

	}

	const brush = new Brush( new BoxGeometry(), materials );
	brush.position.x = x;
	brush.updateMatrixWorld();
	return brush;

}

function makeBox( x = 0 ) {

	const brush = new Brush( new BoxGeometry() );
	brush.position.x = x;
	brush.updateMatrixWorld();
	return brush;

}

describe( 'Evaluator batch results', () => {

	it( 'produces independent, internally consistent results for every operation in one batch.', () => {

		const evaluator = new Evaluator();
		const a = makeMultiMaterialBox( 0 );
		const b = makeMultiMaterialBox( 0.25 );

		const targets = [ new Brush(), new Brush(), new Brush(), new Brush() ];
		evaluator.evaluate(
			a,
			b,
			[ SUBTRACTION, INTERSECTION, ADDITION, REVERSE_SUBTRACTION ],
			targets,
		);

		targets.forEach( ( target, i ) => {

			validateRenderableGeometry( target, `result ${ i }` );
			expect( target.geometry.drawRange.count ).toBeGreaterThan( 0 );

		} );

		// every result must carry its own material array rather than sharing a mutated one
		const materialLists = targets.map( target => target.material );
		expect( new Set( materialLists ).size ).toBe( targets.length );

	} );

	it( 'keeps group and material correspondence consistent without consolidation.', () => {

		const evaluator = new Evaluator();
		evaluator.consolidateGroups = false;
		evaluator.removeUnusedMaterials = false;

		const a = makeMultiMaterialBox( 0 );
		const b = makeMultiMaterialBox( 0.25 );

		const targets = [ new Brush(), new Brush() ];
		evaluator.evaluate( a, b, [ SUBTRACTION, INTERSECTION ], targets );

		targets.forEach( ( target, i ) => {

			validateRenderableGeometry( target, `unconsolidated result ${ i }` );

			// every referenced material index must point at a material owned by that result
			for ( const group of target.geometry.groups ) {

				expect( target.material[ group.materialIndex ] ).toBeTruthy();

			}

		} );

	} );

	it( 'does not create groups or assign materials for empty results.', () => {

		const evaluator = new Evaluator();

		// disjoint boxes have an empty intersection
		const a = makeBox( - 5 );
		const b = makeBox( 5 );

		const intersectionTarget = new Brush();
		evaluator.evaluate( a, b, INTERSECTION, intersectionTarget );

		expect( intersectionTarget.geometry.groups ).toHaveLength( 0 );
		expect( intersectionTarget.geometry.drawRange.count ).toBe( 0 );
		expect( intersectionTarget.material ).toEqual( [] );
		validateRenderableGeometry( intersectionTarget, 'empty intersection' );

	} );

	it( 'produces both empty and non-empty results correctly in the same batch.', () => {

		const evaluator = new Evaluator();
		const disjointA = makeBox( - 5 );
		const disjointB = makeBox( 5 );

		const emptyTarget = new Brush();
		const fullTarget = new Brush();
		evaluator.evaluate(
			disjointA,
			disjointB,
			[ INTERSECTION, ADDITION ],
			[ emptyTarget, fullTarget ],
		);

		expect( emptyTarget.geometry.groups ).toHaveLength( 0 );
		expect( emptyTarget.geometry.drawRange.count ).toBe( 0 );
		expect( emptyTarget.material ).toEqual( [] );

		validateRenderableGeometry( fullTarget, 'addition' );
		expect( fullTarget.geometry.drawRange.count ).toBeGreaterThan( 0 );
		expect( fullTarget.material.length ).toBeGreaterThan( 0 );

	} );

	it( 'supports batches containing only hollow operations.', () => {

		const evaluator = new Evaluator();
		const a = makeMultiMaterialBox( 0 );
		const b = makeMultiMaterialBox( 0.25 );

		const hollowIntersection = new Brush();
		const hollowSubtraction = new Brush();
		expect( () => {

			evaluator.evaluate(
				a,
				b,
				[ HOLLOW_INTERSECTION, HOLLOW_SUBTRACTION ],
				[ hollowIntersection, hollowSubtraction ],
			);

		} ).not.toThrow();

		validateRenderableGeometry( hollowIntersection, 'hollow intersection' );
		validateRenderableGeometry( hollowSubtraction, 'hollow subtraction' );

	} );

	it( 'supports mixed hollow and solid operations in one batch.', () => {

		const evaluator = new Evaluator();
		const a = makeBox( 0 );
		const b = makeBox( 0.25 );

		const targets = [ new Brush(), new Brush(), new Brush() ];
		expect( () => {

			evaluator.evaluate(
				a,
				b,
				[ HOLLOW_INTERSECTION, HOLLOW_SUBTRACTION, ADDITION ],
				targets,
			);

		} ).not.toThrow();

		targets.forEach( ( target, i ) => validateRenderableGeometry( target, `mixed result ${ i }` ) );

	} );

} );
